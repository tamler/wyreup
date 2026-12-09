---
'@wyreup/core': major
'@wyreup/cli': major
'@wyreup/mcp': major
'@wyreup/exceljs': minor
'@wyreup/onnxruntime-node': minor
'@wyreup/transformers': minor
---

Require Node.js 22.13.0 or newer and upgrade vulnerable PDF, XML, SVG, YAML, and HTML dependencies. AI tools use the maintained @wyreup/transformers optional peer in core and include it in CLI/MCP, preserving native inference with patched image processing and archive installation. Consumers explicitly installing the previous @huggingface/transformers peer should replace it with @wyreup/transformers.

Spreadsheet tools use @wyreup/exceljs, replacing vulnerable UUID code in both Node and rebuilt browser distributions with native cryptographic UUID generation.

Upgrade OpenPGP.js to the supported 6 release line. Standard v4 keys, armored/binary messages and detached signatures remain interoperable. Browser cryptography requires a secure context; signatures use the upstream SHA512 preference and random salt notation. Experimental legacy v5 entities and legacy AEAD key formats retain the new library's default rejection behavior.
