mod protocol;
pub mod strict;

use protocol::{validate_options, MAX_INPUT, MAX_OPTIONS};
use std::sync::Mutex;

const OK: u32 = 0;
const BAD_STATE: u32 = 1;
const BAD_LENGTH: u32 = 2;
const BAD_OPTIONS: u32 = 3;
const BAD_SIGNATURE: u32 = 4;
const RESULT_BUDGET: u32 = 5;

#[derive(PartialEq)]
enum Phase { Empty, Writable, Decoded }

struct State {
    phase: Phase,
    input: Vec<u8>,
    options: Vec<u8>,
    result: Vec<u8>,
}

static STATE: Mutex<State> = Mutex::new(State {
    phase: Phase::Empty,
    input: Vec::new(), options: Vec::new(), result: Vec::new(),
});

#[no_mangle]
pub extern "C" fn dwg_begin(input_len: u32, options_len: u32) -> u32 {
    let Ok(mut state) = STATE.try_lock() else { return BAD_STATE; };
    if state.phase != Phase::Empty { return BAD_STATE; }
    if input_len == 0 || input_len as usize > MAX_INPUT || options_len == 0 || options_len as usize > MAX_OPTIONS {
        return BAD_LENGTH;
    }
    state.input = vec![0; input_len as usize];
    state.options = vec![0; options_len as usize];
    state.result = Vec::new();
    state.phase = Phase::Writable;
    OK
}

#[no_mangle]
pub extern "C" fn dwg_input_ptr() -> u32 {
    let Ok(state) = STATE.try_lock() else { return 0; };
    if state.phase == Phase::Writable { state.input.as_ptr() as u32 } else { 0 }
}

#[no_mangle]
pub extern "C" fn dwg_options_ptr() -> u32 {
    let Ok(state) = STATE.try_lock() else { return 0; };
    if state.phase == Phase::Writable { state.options.as_ptr() as u32 } else { 0 }
}

#[no_mangle]
pub extern "C" fn dwg_decode() -> u32 {
    let Ok(mut state) = STATE.try_lock() else { return BAD_STATE; };
    if state.phase != Phase::Writable { return BAD_STATE; }
    state.phase = Phase::Decoded;
    if validate_options(&state.options).is_err() { return BAD_OPTIONS; }
    if state.input.len() < 6 || &state.input[..2] != b"AC" || !state.input[2..6].iter().all(u8::is_ascii_digit) {
        return BAD_SIGNATURE;
    }
    match protocol::unsupported_version() {
        Ok(result) => { state.result = result; OK },
        Err(()) => RESULT_BUDGET,
    }
}

#[no_mangle]
pub extern "C" fn dwg_result_ptr() -> u32 {
    let Ok(state) = STATE.try_lock() else { return 0; };
    if state.phase == Phase::Decoded && !state.result.is_empty() { state.result.as_ptr() as u32 } else { 0 }
}

#[no_mangle]
pub extern "C" fn dwg_result_len() -> u32 {
    let Ok(state) = STATE.try_lock() else { return 0; };
    if state.phase == Phase::Decoded { state.result.len() as u32 } else { 0 }
}

#[no_mangle]
pub extern "C" fn dwg_reset() {
    if let Ok(mut state) = STATE.try_lock() {
        state.input = Vec::new(); state.options = Vec::new(); state.result = Vec::new();
        state.phase = Phase::Empty;
    }
}
