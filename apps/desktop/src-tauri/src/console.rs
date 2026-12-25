//! A windowed program starts without a console. In `--cli` mode this connects
//! it to the terminal it was started from; redirected output (pipes of an AI
//! client, files) is left alone.

use windows_sys::Win32::{
    Foundation::{GENERIC_READ, GENERIC_WRITE, HANDLE, INVALID_HANDLE_VALUE},
    Storage::FileSystem::{CreateFileW, GetFileType, FILE_SHARE_READ, FILE_SHARE_WRITE, FILE_TYPE_UNKNOWN, OPEN_EXISTING},
    System::Console::{
        AttachConsole, GetStdHandle, SetConsoleOutputCP, SetStdHandle, ATTACH_PARENT_PROCESS, STD_ERROR_HANDLE, STD_INPUT_HANDLE,
        STD_OUTPUT_HANDLE,
    },
};

fn open(name: &str) -> HANDLE {
    let wide: Vec<u16> = name.encode_utf16().chain([0]).collect();
    let access = GENERIC_READ | GENERIC_WRITE;
    // SAFETY: a NUL-terminated name; the handle lives as long as the process.
    unsafe {
        CreateFileW(wide.as_ptr(), access, FILE_SHARE_READ | FILE_SHARE_WRITE, std::ptr::null(), OPEN_EXISTING, 0, std::ptr::null_mut())
    }
}

pub fn attach() {
    // SAFETY: plain console calls; every handle is checked.
    unsafe {
        let usable = |id| {
            let h = GetStdHandle(id);
            !h.is_null() && h != INVALID_HANDLE_VALUE && GetFileType(h) != FILE_TYPE_UNKNOWN
        };
        let missing: Vec<_> = [(STD_INPUT_HANDLE, "CONIN$"), (STD_OUTPUT_HANDLE, "CONOUT$"), (STD_ERROR_HANDLE, "CONOUT$")]
            .into_iter()
            .filter(|(id, _)| !usable(*id))
            .collect();
        if missing.is_empty() || AttachConsole(ATTACH_PARENT_PROCESS) == 0 {
            return;
        }
        SetConsoleOutputCP(65001);
        for (id, name) in missing {
            let h = open(name);
            if h != INVALID_HANDLE_VALUE {
                SetStdHandle(id, h);
            }
        }
    }
}
