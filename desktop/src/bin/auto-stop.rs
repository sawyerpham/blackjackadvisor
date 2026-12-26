#[cfg(windows)]
fn main() -> std::io::Result<()> {
    use std::io::{Read, Write};
    use std::ptr::null_mut;
    use windows_sys::Win32::{
        System::Threading::GetCurrentThreadId,
        UI::{
            Input::KeyboardAndMouse::{
                RegisterHotKey, UnregisterHotKey, MOD_ALT, MOD_CONTROL, MOD_NOREPEAT, MOD_SHIFT,
                VK_X,
            },
            WindowsAndMessaging::{
                GetMessageW, PeekMessageW, PostThreadMessageW, MSG, PM_NOREMOVE, WM_HOTKEY, WM_QUIT,
            },
        },
    };
    const ID: i32 = 0x424a;
    let test = std::env::args().any(|arg| arg == "--self-test");
    let mut msg = MSG::default();
    let thread = unsafe { GetCurrentThreadId() };
    unsafe {
        PeekMessageW(&mut msg, null_mut(), 0, 0, PM_NOREMOVE);
        if RegisterHotKey(
            null_mut(),
            ID,
            MOD_CONTROL | MOD_SHIFT | MOD_ALT | MOD_NOREPEAT,
            VK_X as u32,
        ) == 0
        {
            return Err(std::io::Error::last_os_error());
        }
    }
    println!("READY");
    std::io::stdout().flush()?;
    if test {
        unsafe {
            PostThreadMessageW(thread, WM_HOTKEY, ID as usize, 0);
        }
    } else {
        std::thread::spawn(move || {
            let _ = std::io::stdin().read(&mut [0u8; 1]);
            unsafe {
                PostThreadMessageW(thread, WM_QUIT, 0, 0);
            }
        });
    }
    while unsafe { GetMessageW(&mut msg, null_mut(), 0, 0) } > 0 {
        if msg.message == WM_HOTKEY && msg.wParam == ID as usize {
            println!("STOP");
            std::io::stdout().flush()?;
            if test {
                break;
            }
        }
    }
    unsafe {
        UnregisterHotKey(null_mut(), ID);
    }
    Ok(())
}

#[cfg(not(windows))]
fn main() {}
