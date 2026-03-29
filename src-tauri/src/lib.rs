use serde::Serialize;
use tauri::PhysicalPosition;
use tauri::PhysicalSize;

#[derive(Serialize)]
struct MonitorBounds {
    x: i32,
    y: i32,
    width: u32,
    height: u32,
}

#[derive(Serialize)]
struct WindowBounds {
    width: u32,
    height: u32,
}

#[tauri::command]
fn start_drag(window: tauri::Window) {
    let _ = window.start_dragging();
}

#[tauri::command]
fn quit(app: tauri::AppHandle) {
    app.exit(0);
}

#[tauri::command]
fn get_position(window: tauri::Window) -> (i32, i32) {
    match window.outer_position() {
        Ok(pos) => (pos.x, pos.y),
        Err(_) => (0, 0),
    }
}

#[tauri::command]
fn set_position(window: tauri::Window, x: i32, y: i32) {
    let _ = window.set_position(PhysicalPosition::new(x, y));
}

#[tauri::command]
fn get_monitor_size(window: tauri::Window) -> (u32, u32) {
    match window.current_monitor() {
        Ok(Some(monitor)) => {
            let size = monitor.size();
            (size.width, size.height)
        }
        _ => (1920, 1080),
    }
}

#[tauri::command]
fn get_monitor_bounds(window: tauri::Window) -> MonitorBounds {
    match window.current_monitor() {
        Ok(Some(monitor)) => {
            let position = monitor.position();
            let size = monitor.size();
            MonitorBounds {
                x: position.x,
                y: position.y,
                width: size.width,
                height: size.height,
            }
        }
        _ => MonitorBounds {
            x: 0,
            y: 0,
            width: 1920,
            height: 1080,
        },
    }
}

#[tauri::command]
fn get_window_bounds(window: tauri::Window) -> WindowBounds {
    match window.outer_size() {
        Ok(PhysicalSize { width, height }) => WindowBounds { width, height },
        Err(_) => WindowBounds {
            width: 400,
            height: 500,
        },
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            start_drag,
            quit,
            get_position,
            set_position,
            get_monitor_size,
            get_monitor_bounds,
            get_window_bounds
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
