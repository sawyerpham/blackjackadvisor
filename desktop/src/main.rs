#![cfg_attr(windows, windows_subsystem = "windows")]
mod download;
mod rollback;
mod runtime;
mod updates;
use blackjack_advisor::{recognition::Reader, solver::Solver, table, text};
use serde_json::{json, Value};
use std::{
    io::{BufRead, BufReader, Read, Write},
    path::PathBuf,
    process::{Child, ChildStdout, Command, Stdio},
    sync::Mutex,
};
use tauri::{
    ipc::{InvokeBody, Request},
    Manager, State, WebviewWindow, WebviewWindowBuilder,
};
use updates::Updates;

/// The last startup step reached, reported if the desktop check stops responding.
static STEP: Mutex<&str> = Mutex::new("opening the window");

fn step(name: &'static str) {
    if let Ok(mut step) = STEP.lock() {
        *step = name;
    }
}

struct Bridge {
    process: Child,
    output: BufReader<ChildStdout>,
}

impl Bridge {
    /// Start a private Chromium helper, selecting the packaged runtime or the checkout.
    fn launch(
        app: &tauri::App,
        test: bool,
        runtime: Option<&runtime::Runtime>,
    ) -> Result<Self, Box<dyn std::error::Error>> {
        let root = if runtime.is_some() {
            app.path().resource_dir()?.join("bridge")
        } else {
            PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..")
        };
        let data = if test {
            std::env::temp_dir().join(format!("bj-desktop-test-{}", std::process::id()))
        } else {
            app.path().app_data_dir()?
        };
        let mut cmd = if let Some(runtime) = runtime {
            let dir = runtime.directory()?;
            let mut cmd = Command::new(dir.join(runtime::NODE));
            cmd.env(
                "BJ_STOP",
                root.join(if cfg!(windows) {
                    "auto-stop.exe"
                } else {
                    "auto-stop"
                }),
            );
            cmd.env("BJ_CHROMIUM", dir.join(runtime::CHROME));
            cmd
        } else {
            Command::new("node")
        };
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000);
        }
        cmd.current_dir(&root).arg("bridge/main.js").arg(data);
        if test {
            cmd.arg("--self-test");
        }
        let mut process = cmd.stdin(Stdio::piped()).stdout(Stdio::piped()).spawn()?;
        let output = BufReader::new(process.stdout.take().ok_or("Missing table output")?);
        Ok(Self { process, output })
    }

    fn stopped(&mut self) -> bool {
        self.process.stdin.take();
        for _ in 0..100 {
            match self.process.try_wait() {
                Ok(Some(status)) => return status.success(),
                Err(_) => return false,
                Ok(None) => std::thread::sleep(std::time::Duration::from_millis(50)),
            }
        }
        false
    }

    fn request(&mut self, cmd: Value) -> Result<Value, String> {
        let input = self.process.stdin.as_mut().ok_or("Table closed")?;
        writeln!(input, "{}", cmd).map_err(|_| "Table disconnected")?;
        let mut line = String::new();
        if self
            .output
            .read_line(&mut line)
            .map_err(|_| "Table disconnected")?
            == 0
        {
            return Err("Table unavailable. Restart Blackjack Advisor.".into());
        }
        let reply: Value =
            serde_json::from_str(&line).map_err(|_| "Invalid response from table")?;
        if let Some(error) = reply["error"].as_str() {
            return Err(error.into());
        }
        Ok(reply["result"].clone())
    }
}

struct Desktop {
    bridge: Mutex<Bridge>,
    previous_size: Mutex<Option<tauri::PhysicalSize<u32>>>,
    reader: Mutex<Reader>,
    solver: Mutex<Solver>,
    test: bool,
}

#[tauri::command]
fn compact(window: WebviewWindow, state: State<Desktop>, active: bool) -> Result<(), String> {
    let mut previous = state
        .previous_size
        .lock()
        .map_err(|_| "Display unavailable")?;
    if active {
        if previous.is_none() {
            *previous = Some(window.inner_size().map_err(|e| e.to_string())?);
        }
        window
            .set_size(tauri::LogicalSize::new(440., 540.))
            .map_err(|e| e.to_string())?;
    } else if let Some(size) = previous.take() {
        window.set_size(size).map_err(|e| e.to_string())?;
    }
    window.set_always_on_top(active).map_err(|e| e.to_string())
}

#[tauri::command]
fn open_data(app: tauri::AppHandle) -> Result<(), String> {
    let path = app.path().app_data_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&path).map_err(|e| e.to_string())?;
    Command::new(if cfg!(windows) {
        "explorer.exe"
    } else {
        "/usr/bin/open"
    })
    .arg(path)
    .spawn()
    .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
async fn control(app: tauri::AppHandle, command: Value) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<Desktop>();
        match command["op"].as_str() {
            Some("score") => {
                let input = serde_json::from_value(command).map_err(|e| e.to_string())?;
                let mut solver = state.solver.lock().map_err(|_| "Solver unavailable")?;
                table::score(&mut solver, input)
            }
            Some("next") => {
                let input = serde_json::from_value(command).map_err(|e| e.to_string())?;
                Ok(json!(table::next(input)))
            }
            Some("layout" | "frame") => Err("Reserved command".into()),
            _ => state
                .bridge
                .lock()
                .map_err(|_| "Table unavailable")?
                .request(command),
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn frame(app: tauri::AppHandle, clip: Option<Value>) -> Result<tauri::ipc::Response, String> {
    step("capturing the table");
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<Desktop>();
        let mut bridge = state.bridge.lock().map_err(|_| "Table unavailable")?;
        let meta = bridge.request(json!({"op":"frame","clip":clip}))?;
        let len = meta["length"]
            .as_u64()
            .filter(|&n| n > 0 && n <= 128 * 1024 * 1024)
            .ok_or("Invalid frame length")? as usize;
        let mut data = serde_json::to_vec(&meta).map_err(|_| "Invalid metadata")?;
        data.push(b'\n');
        let header = data.len();
        data.resize(header + len, 0);
        bridge
            .output
            .read_exact(&mut data[header..])
            .map_err(|_| "Incomplete table image")?;
        step("showing the captured table");
        Ok(tauri::ipc::Response::new(data))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn initialize(app: tauri::AppHandle, window: WebviewWindow) -> Result<bool, String> {
    step("placing the windows");
    #[cfg(not(windows))]
    let layout_request = json!({"op":"layout"});
    #[cfg(windows)]
    let layout_request = {
        let primary = window.primary_monitor().map_err(|e| e.to_string())?;
        let monitors = window.available_monitors().map_err(|e|e.to_string())?.into_iter().map(|m|{
            let area=m.work_area();
            json!({"primary":primary.as_ref().is_some_and(|p|p.position()==m.position()),
                "x":m.position().x,"y":m.position().y,"scale":m.scale_factor(),
                "left":area.position.x,"top":area.position.y,"width":area.size.width,"height":area.size.height})
        }).collect::<Vec<_>>();
        json!({"op":"layout","monitors":monitors})
    };
    let (test, layout) = tauri::async_runtime::spawn_blocking(move || -> Result<_, String> {
        let state = app.state::<Desktop>();
        let mut bridge = state.bridge.lock().map_err(|_| "Table unavailable")?;
        bridge.request(json!({"op":"stop","reason":"layout"}))?;
        Ok((state.test, bridge.request(layout_request)?))
    })
    .await
    .map_err(|e| e.to_string())??;
    if let (Some(x), Some(y), Some(w), Some(h)) = (
        layout["left"].as_f64(),
        layout["top"].as_f64(),
        layout["width"].as_f64(),
        layout["height"].as_f64(),
    ) {
        #[cfg(not(windows))]
        {
            let _ = window.set_position(tauri::LogicalPosition::new(x, y));
            let _ = window.set_size(tauri::LogicalSize::new(w, h));
        }
        #[cfg(windows)]
        {
            let _ = window.set_position(tauri::PhysicalPosition::new(x as i32, y as i32));
            if let (Ok(frame), Ok(content)) = (window.outer_size(), window.inner_size()) {
                let width = (w as u32).saturating_sub(frame.width.saturating_sub(content.width));
                let height = (h as u32).saturating_sub(frame.height.saturating_sub(content.height));
                let _ = window.set_size(tauri::PhysicalSize::new(width, height));
            }
        }
    }
    Ok(test)
}

#[tauri::command]
fn train(state: State<Desktop>, request: Request<'_>) -> Result<(), String> {
    step("learning the rank shapes");
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("Invalid font data".into());
    };
    state
        .reader
        .lock()
        .map_err(|_| "Reader unavailable")?
        .train(bytes)
}

#[tauri::command]
fn recognize(
    state: State<Desktop>,
    request: Request<'_>,
) -> Result<Vec<Vec<(String, u8)>>, String> {
    step("reading ranks");
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("Invalid rank data".into());
    };
    state
        .reader
        .lock()
        .map_err(|_| "Reader unavailable")?
        .read(bytes)
}

#[tauri::command]
async fn text(request: Request<'_>) -> Result<Vec<text::Line>, String> {
    step("reading button names");
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("Invalid text image".into());
    };
    let bytes = bytes.clone();
    tauri::async_runtime::spawn_blocking(move || text::read(&bytes))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
fn checked(app: tauri::AppHandle, error: String) {
    if app.state::<Desktop>().test {
        if error.is_empty() {
            println!("PASS — desktop controller, table, rank reader, counts, advice and action selection.");
            app.exit(0);
        } else {
            eprintln!("Desktop check failed: {error}");
            app.exit(1);
        }
    }
}

fn main() {
    let test = std::env::args().any(|s| s == "--self-test");
    tauri::Builder::default()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(move |app| {
            let resources = app.path().resource_dir()?.join("bridge");
            let local = if test {
                std::env::var_os("BJ_TEST_RUNTIME")
                    .map(PathBuf::from)
                    .unwrap_or_else(std::env::temp_dir)
            } else {
                app.path().app_local_data_dir()?
            };
            if !test {
                let path = local.join("native-incidents.log");
                let prior = std::panic::take_hook();
                std::panic::set_hook(Box::new(move |info| {
                    if let Ok(mut log) = std::fs::File::options()
                        .create(true)
                        .append(true)
                        .open(&path)
                    {
                        let _ = writeln!(
                            log,
                            "{:?} native failure {}",
                            std::time::SystemTime::now(),
                            env!("CARGO_PKG_VERSION")
                        );
                    }
                    prior(info);
                }));
            }
            let runtime = resources
                .join("bridge/main.js")
                .is_file()
                .then(|| runtime::Runtime::new(&resources, &local));
            if test && std::env::var_os("BJ_TEST_RUNTIME").is_some() {
                if let Some(runtime) = &runtime {
                    runtime.preserve()?;
                }
            }
            let bridge = Bridge::launch(app, test, runtime.as_ref())?;
            app.manage(Updates::new(&local, if test { None } else { runtime }));
            app.manage(Desktop {
                bridge: Mutex::new(bridge),
                previous_size: Mutex::default(),
                reader: Mutex::default(),
                solver: Mutex::default(),
                test,
            });
            WebviewWindowBuilder::from_config(app, &app.config().app.windows[0])?
                .on_navigation(|url| {
                    matches!(
                        (url.scheme(), url.host_str()),
                        ("tauri", Some("localhost")) | ("http" | "https", Some("tauri.localhost"))
                    ) && matches!(url.path(), "/" | "/index.html")
                })
                .visible(!test)
                .build()?;
            Updates::start(app.handle());
            if test {
                std::thread::spawn(|| {
                    std::thread::sleep(std::time::Duration::from_secs(150));
                    let step = STEP.lock().map_or("an unknown step", |step| *step);
                    eprintln!("Desktop check timed out while {step}");
                    std::process::exit(1);
                });
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            control,
            compact,
            open_data,
            frame,
            initialize,
            train,
            recognize,
            text,
            checked,
            updates::update_status,
            updates::check_updates,
            updates::update_preference
        ])
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::Destroyed = event {
                if let Ok(mut bridge) = window.state::<Desktop>().bridge.lock() {
                    bridge.process.stdin.take();
                }
            }
        })
        .build(tauri::generate_context!())
        .expect("Unable to launch Blackjack Advisor")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                let stopped = || {
                    app.state::<Desktop>()
                        .bridge
                        .try_lock()
                        .is_ok_and(|mut bridge| bridge.stopped())
                };
                if let Err(error) = app.state::<Updates>().finish(stopped) {
                    eprintln!("Could not install the update: {error}");
                }
            }
        });
}
