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
        std::thread::spawn(|| loop {
            println!("{}", if unlocked() { "PULSE" } else { "SUSPEND" });
            if std::io::stdout().flush().is_err() {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(500));
        });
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

#[cfg(windows)]
fn unlocked() -> bool {
    use std::ptr::null_mut;
    use windows_sys::Win32::System::RemoteDesktop::*;
    let mut buffer = null_mut();
    let mut bytes = 0;
    unsafe {
        if WTSQuerySessionInformationW(
            null_mut(),
            WTS_CURRENT_SESSION,
            WTSSessionInfoEx,
            &mut buffer,
            &mut bytes,
        ) == 0
        {
            return false;
        }
        let active = if bytes as usize >= std::mem::size_of::<WTSINFOEXW>() && !buffer.is_null() {
            let info = &*buffer.cast::<WTSINFOEXW>();
            let session = &info.Data.WTSInfoExLevel1;
            info.Level == 1
                && session.SessionState == WTSActive
                && session.SessionFlags as u32 == WTS_SESSIONSTATE_UNLOCK
        } else {
            false
        };
        WTSFreeMemory(buffer.cast());
        active
    }
}
