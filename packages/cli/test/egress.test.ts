import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import {
  installEgressLock,
  EgressBlockedError,
  _resetEgressLockForTests,
} from '../src/lib/safety/egress.js';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

let server: Server;
let port: number;
let targetServer: Server;
let targetPort: number;
let capturedHeaders: Record<string, string | string[] | undefined>;

beforeEach(async () => {
  _resetEgressLockForTests();
  capturedHeaders = {};
  await new Promise<void>((resolve) => {
    targetServer = createServer((req, res) => {
      capturedHeaders = req.headers;
      res.writeHead(200);
      res.end('target');
    });
    targetServer.listen(0, '127.0.0.1', () => {
      targetPort = (targetServer.address() as AddressInfo).port;
      resolve();
    });
  });
  await new Promise<void>((resolve) => {
    server = createServer((req, res) => {
      if (req.url === '/ok') {
        res.writeHead(200);
        res.end('ok');
        return;
      }
      if (req.url === '/redirect-external') {
        res.writeHead(302, { location: 'http://evil.example/' });
        res.end();
        return;
      }
      if (req.url === '/redirect-allowed-cross-origin') {
        res.writeHead(302, { location: `http://127.0.0.1:${targetPort}/capture` });
        res.end();
        return;
      }
      res.writeHead(404);
      res.end();
    });
    server.listen(0, '127.0.0.1', () => {
      port = (server.address() as AddressInfo).port;
      resolve();
    });
  });
});

afterEach(async () => {
  const currentServer = server as Server | undefined;
  const currentTargetServer = targetServer as Server | undefined;
  currentServer?.closeAllConnections();
  currentTargetServer?.closeAllConnections();
  if (currentServer) await new Promise<void>((r) => currentServer.close(() => r()));
  if (currentTargetServer) {
    await new Promise<void>((r) => currentTargetServer.close(() => r()));
  }
  _resetEgressLockForTests();
});

describe('CLI egress lock — multi-origin', () => {
  it('allows fetch to any of the configured origins', async () => {
    installEgressLock([`http://127.0.0.1:${port}`, 'http://other.example']);
    const r = await fetch(`http://127.0.0.1:${port}/ok`);
    expect(await r.text()).toBe('ok');
  });

  it('blocks an origin not in the allowlist', async () => {
    installEgressLock([`http://127.0.0.1:${port}`, 'http://models.example']);
    await expect(fetch('http://evil.example/')).rejects.toBeInstanceOf(EgressBlockedError);
  });

  it('strips credentials when following a redirect to another allowed origin', async () => {
    installEgressLock([
      `http://127.0.0.1:${port}`,
      `http://127.0.0.1:${targetPort}`,
    ]);
    const r = await fetch(`http://127.0.0.1:${port}/redirect-allowed-cross-origin`, {
      headers: {
        Authorization: 'Bearer secret',
        Cookie: 'session=secret',
        'Proxy-Authorization': 'Basic secret',
      },
    });
    expect(await r.text()).toBe('target');
    expect(capturedHeaders['authorization']).toBeUndefined();
    expect(capturedHeaders['cookie']).toBeUndefined();
    expect(capturedHeaders['proxy-authorization']).toBeUndefined();
  });

  it('blocks a cross-origin redirect even when the initial origin is allowed', async () => {
    installEgressLock([`http://127.0.0.1:${port}`]);
    await expect(fetch(`http://127.0.0.1:${port}/redirect-external`)).rejects.toBeInstanceOf(
      EgressBlockedError,
    );
  });

  it('idempotent: second install is a no-op', async () => {
    installEgressLock([`http://127.0.0.1:${port}`]);
    installEgressLock(['http://other.example']); // ignored
    await expect(fetch('http://other.example/')).rejects.toBeInstanceOf(EgressBlockedError);
  });
});
