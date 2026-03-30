use serde::{Deserialize, Serialize};
use std::{
    sync::{Arc, Mutex},
    thread,
};
use tauri::{
    menu::{Menu, MenuItem},
    tray::TrayIconBuilder,
    AppHandle, Manager, PhysicalPosition, PhysicalSize,
};
use tiny_http::{Header, Method, Response, Server, StatusCode};

const MAIN_WINDOW_LABEL: &str = "main";
const TRAY_ICON_ID: &str = "husky-pet-tray";
const TRAY_TOGGLE_ID: &str = "tray_toggle";
const TRAY_QUIT_ID: &str = "tray_quit";
const CONTROL_HTTP_ADDR: &str = "127.0.0.1:47831";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum PetControlCommand {
    ShowWindow,
    HideWindow,
    ToggleVisibility,
    StartWalking,
    StopWalking,
    ResetPose,
    PlayAction { name: String },
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct PetStateReport {
    visible: bool,
    walking: bool,
    current_action: Option<String>,
    available_actions: Vec<String>,
}

#[derive(Default)]
struct SharedPetState {
    state: PetStateReport,
}

#[derive(Clone, Default)]
struct PetStateStore(Arc<Mutex<SharedPetState>>);

#[derive(Clone, Default)]
struct WindowVisibilityState(Arc<Mutex<WindowVisibilityInner>>);

#[derive(Default)]
struct WindowVisibilityInner {
    hidden: bool,
    last_position: Option<(i32, i32)>,
}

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
fn hide_window(app: tauri::AppHandle, state: tauri::State<WindowVisibilityState>) {
    hide_main_window(&app, &state);
}

#[tauri::command]
fn show_window(app: tauri::AppHandle, state: tauri::State<WindowVisibilityState>) {
    show_main_window(&app, &state);
}

#[tauri::command]
fn report_pet_state(state: tauri::State<PetStateStore>, payload: PetStateReport) {
    if let Ok(mut guard) = state.0.lock() {
        guard.state = payload;
    }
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

fn hide_main_window(app: &AppHandle, state: &WindowVisibilityState) {
    if let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) {
        let mut guard = match state.0.lock() {
            Ok(guard) => guard,
            Err(_) => return,
        };

        if !guard.hidden {
            if let Ok(position) = window.outer_position() {
                guard.last_position = Some((position.x, position.y));
            }
        }

        let offscreen = match window.current_monitor() {
            Ok(Some(monitor)) => {
                let pos = monitor.position();
                let size = monitor.size();
                PhysicalPosition::new(pos.x + size.width as i32 + 240, pos.y + 80)
            }
            _ => PhysicalPosition::new(10_000, 10_000),
        };

        let _ = window.set_position(offscreen);
        let _ = window.hide();
        guard.hidden = true;
    }
}

fn show_main_window(app: &AppHandle, state: &WindowVisibilityState) {
    if let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) {
        let restore_position = state
            .0
            .lock()
            .ok()
            .and_then(|mut guard| {
                guard.hidden = false;
                guard.last_position
            });

        if let Some((x, y)) = restore_position {
            let _ = window.set_position(PhysicalPosition::new(x, y));
        }

        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

fn toggle_main_window(app: &AppHandle, state: &WindowVisibilityState) {
    let hidden = state.0.lock().map(|guard| guard.hidden).unwrap_or(false);
    if hidden {
        show_main_window(app, state);
    } else {
        hide_main_window(app, state);
    }
}

fn build_tray(app: &AppHandle) -> tauri::Result<()> {
    let toggle_item = MenuItem::with_id(app, TRAY_TOGGLE_ID, "显示 / 隐藏", true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, TRAY_QUIT_ID, "退出", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&toggle_item, &quit_item])?;

    let mut tray_builder = TrayIconBuilder::with_id(TRAY_ICON_ID)
        .menu(&menu)
        .tooltip("Husky Pet")
        .show_menu_on_left_click(true);

    if let Some(icon) = app.default_window_icon().cloned() {
        tray_builder = tray_builder.icon(icon);
    }

    #[cfg(target_os = "macos")]
    {
        tray_builder = tray_builder.icon_as_template(false);
    }

    tray_builder.build(app)?;
    Ok(())
}

fn json_response<T: Serialize>(status: u16, payload: &T) -> Response<std::io::Cursor<Vec<u8>>> {
    let body = serde_json::to_vec(payload).unwrap_or_else(|_| b"{}".to_vec());
    with_cors_headers(Response::from_data(body).with_status_code(StatusCode(status)))
}

fn with_cors_headers<R>(response: Response<R>) -> Response<R>
where
    R: std::io::Read + Send + 'static,
{
    response
        .with_header(
            Header::from_bytes("Access-Control-Allow-Origin", "*").expect("valid cors origin header"),
        )
        .with_header(
            Header::from_bytes("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
                .expect("valid cors methods header"),
        )
        .with_header(
            Header::from_bytes("Access-Control-Allow-Headers", "Content-Type")
                .expect("valid cors header list"),
        )
}

fn handle_http_command(
    app: &AppHandle,
    visibility: &WindowVisibilityState,
    state: &PetStateStore,
    command: PetControlCommand,
) -> Response<std::io::Cursor<Vec<u8>>> {
    match &command {
        PetControlCommand::ShowWindow => {
            show_main_window(app, visibility);
            if let Ok(mut guard) = state.0.lock() {
                guard.state.visible = true;
            }
        }
        PetControlCommand::HideWindow => {
            hide_main_window(app, visibility);
            if let Ok(mut guard) = state.0.lock() {
                guard.state.visible = false;
            }
        }
        PetControlCommand::ToggleVisibility => {
            toggle_main_window(app, visibility);
            let hidden = visibility.0.lock().map(|guard| guard.hidden).unwrap_or(false);
            if let Ok(mut guard) = state.0.lock() {
                guard.state.visible = !hidden;
            }
        }
        _ => {
            if let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) {
                if let Ok(payload) = serde_json::to_string(&command) {
                    let script = format!(
                        "window.__HUSKY_PET_CONTROL__?.(JSON.parse({payload_literal}));",
                        payload_literal =
                            serde_json::to_string(&payload).unwrap_or_else(|_| "\"{}\"".to_string())
                    );
                    let _ = window.eval(&script);
                }
            }
        }
    }

    json_response(202, &serde_json::json!({ "ok": true }))
}

fn start_control_server(
    app: AppHandle,
    visibility: WindowVisibilityState,
    state: PetStateStore,
) {
    thread::spawn(move || match Server::http(CONTROL_HTTP_ADDR) {
        Ok(server) => {
            for mut request in server.incoming_requests() {
                let method = request.method().clone();
                let path = request.url().to_string();

                let response = match (method, path.as_str()) {
                    (Method::Options, _) => {
                        with_cors_headers(
                            Response::from_data(Vec::new()).with_status_code(StatusCode(204)),
                        )
                    }
                    (Method::Get, "/health") => json_response(
                        200,
                        &serde_json::json!({
                            "ok": true,
                            "address": CONTROL_HTTP_ADDR
                        }),
                    ),
                    (Method::Get, "/state") => {
                        let mut snapshot = state
                            .0
                            .lock()
                            .map(|guard| guard.state.clone())
                            .unwrap_or_default();
                        let hidden = visibility
                            .0
                            .lock()
                            .map(|guard| guard.hidden)
                            .unwrap_or(false);
                        snapshot.visible = !hidden;
                        json_response(200, &snapshot)
                    }
                    (Method::Post, "/state") => {
                        let mut body = String::new();
                        let _ = request.as_reader().read_to_string(&mut body);
                        match serde_json::from_str::<PetStateReport>(&body) {
                            Ok(next_state) => {
                                if let Ok(mut guard) = state.0.lock() {
                                    guard.state = next_state;
                                }
                                json_response(202, &serde_json::json!({ "ok": true }))
                            }
                            Err(error) => json_response(
                                400,
                                &serde_json::json!({
                                    "ok": false,
                                    "error": error.to_string()
                                }),
                            ),
                        }
                    }
                    (Method::Post, "/commands") => {
                        let mut body = String::new();
                        let _ = request.as_reader().read_to_string(&mut body);
                        match serde_json::from_str::<PetControlCommand>(&body) {
                            Ok(command) => handle_http_command(&app, &visibility, &state, command),
                            Err(error) => json_response(
                                400,
                                &serde_json::json!({
                                    "ok": false,
                                    "error": error.to_string()
                                }),
                            ),
                        }
                    }
                    _ => json_response(
                        404,
                        &serde_json::json!({
                            "ok": false,
                            "error": "not_found"
                        }),
                    ),
                };

                let _ = request.respond(response);
            }
        }
        Err(error) => {
            eprintln!("failed to bind control server on {CONTROL_HTTP_ADDR}: {error}");
        }
    });
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let visibility = WindowVisibilityState::default();
    let state = PetStateStore::default();
    let setup_visibility = visibility.clone();
    let menu_visibility = visibility.clone();

    tauri::Builder::default()
        .manage(visibility.clone())
        .manage(state.clone())
        .plugin(tauri_plugin_opener::init())
        .setup(move |app| {
            build_tray(app.handle())?;
            start_control_server(app.handle().clone(), setup_visibility.clone(), state.clone());
            Ok(())
        })
        .on_menu_event(move |app, event| match event.id().as_ref() {
            TRAY_TOGGLE_ID => toggle_main_window(app, &menu_visibility),
            TRAY_QUIT_ID => app.exit(0),
            _ => {}
        })
        .invoke_handler(tauri::generate_handler![
            start_drag,
            quit,
            hide_window,
            show_window,
            report_pet_state,
            get_position,
            set_position,
            get_monitor_size,
            get_monitor_bounds,
            get_window_bounds
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
