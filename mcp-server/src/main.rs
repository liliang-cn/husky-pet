use rmcp::{
    handler::server::{router::tool::ToolRouter, wrapper::Parameters},
    model::{ServerCapabilities, ServerInfo},
    schemars::JsonSchema,
    serde::{Deserialize, Serialize},
    tool, tool_handler, tool_router, ErrorData as McpError, ServerHandler, ServiceExt,
};

const CONTROL_HTTP_ADDR: &str = "http://127.0.0.1:47831";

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

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct PetState {
    visible: bool,
    walking: bool,
    current_action: Option<String>,
    available_actions: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
struct PlayActionArgs {
    #[schemars(description = "Animation/action name, for example Attack, Eating, Gallop_Jump or random")]
    name: String,
}

#[derive(Clone)]
struct PetControlServer {
    tool_router: ToolRouter<Self>,
}

impl PetControlServer {
    fn new() -> Self {
        Self {
            tool_router: Self::tool_router(),
        }
    }

    fn send_http_command(&self, command: &PetControlCommand) -> Result<(), McpError> {
        let response = ureq::post(format!("{CONTROL_HTTP_ADDR}/commands"))
            .content_type("application/json")
            .send(serde_json::to_string(command).unwrap_or_else(|_| "{}".to_string()))
            .map_err(|error| {
                McpError::internal_error(
                    "pet_command_request_failed",
                    Some(serde_json::json!({ "message": error.to_string() })),
                )
            })?;

        if !response.status().is_success() {
            return Err(McpError::internal_error(
                "pet_command_bad_status",
                Some(serde_json::json!({ "status": response.status().as_u16() })),
            ));
        }

        Ok(())
    }

    fn state_snapshot(&self) -> Result<PetState, McpError> {
        let response = ureq::get(format!("{CONTROL_HTTP_ADDR}/state"))
            .call()
            .map_err(|error| {
                McpError::internal_error(
                    "pet_state_request_failed",
                    Some(serde_json::json!({ "message": error.to_string() })),
                )
            })?;

        let mut body = response.into_body();
        let text = body.read_to_string().map_err(|error| {
            McpError::internal_error(
                "pet_state_read_failed",
                Some(serde_json::json!({ "message": error.to_string() })),
            )
        })?;

        serde_json::from_str::<PetState>(&text).map_err(|error| {
            McpError::internal_error(
                "pet_state_decode_failed",
                Some(serde_json::json!({ "message": error.to_string() })),
            )
        })
    }
}

#[tool_router]
impl PetControlServer {
    #[tool(description = "Show the desktop pet window")]
    fn show(&self) -> Result<String, McpError> {
        self.send_http_command(&PetControlCommand::ShowWindow)?;
        Ok("Desktop pet window shown.".to_string())
    }

    #[tool(description = "Hide the desktop pet window")]
    fn hide(&self) -> Result<String, McpError> {
        self.send_http_command(&PetControlCommand::HideWindow)?;
        Ok("Desktop pet window hidden.".to_string())
    }

    #[tool(description = "Toggle visibility of the desktop pet window")]
    fn toggle_visibility(&self) -> Result<String, McpError> {
        self.send_http_command(&PetControlCommand::ToggleVisibility)?;
        Ok("Desktop pet visibility toggled.".to_string())
    }

    #[tool(description = "Start the husky walking/running animation")]
    fn start_walking(&self) -> Result<String, McpError> {
        self.send_http_command(&PetControlCommand::StartWalking)?;
        Ok("Desktop pet started walking.".to_string())
    }

    #[tool(description = "Stop the husky walking/running animation")]
    fn stop_walking(&self) -> Result<String, McpError> {
        self.send_http_command(&PetControlCommand::StopWalking)?;
        Ok("Desktop pet stopped walking.".to_string())
    }

    #[tool(description = "Reset the husky to its initial pose and front-facing position")]
    fn reset_pose(&self) -> Result<String, McpError> {
        self.send_http_command(&PetControlCommand::ResetPose)?;
        Ok("Desktop pet reset to its initial pose.".to_string())
    }

    #[tool(description = "Play a specific pet action or animation clip")]
    fn play_action(&self, Parameters(args): Parameters<PlayActionArgs>) -> Result<String, McpError> {
        let action_name = args.name;
        self.send_http_command(&PetControlCommand::PlayAction {
            name: action_name.clone(),
        })?;
        Ok(format!("Requested pet action: {action_name}."))
    }

    #[tool(description = "Get the current pet state")]
    fn get_state(&self) -> Result<String, McpError> {
        let state = self.state_snapshot()?;
        serde_json::to_string_pretty(&state).map_err(|error| {
            McpError::internal_error(
                "pet_state_encode_failed",
                Some(serde_json::json!({ "message": error.to_string() })),
            )
        })
    }

    #[tool(description = "List the available animation/action names reported by the running pet app")]
    fn list_actions(&self) -> Result<String, McpError> {
        let state = self.state_snapshot()?;
        Ok(state.available_actions.join(", "))
    }
}

#[tool_handler]
impl ServerHandler for PetControlServer {
    fn get_info(&self) -> ServerInfo {
        ServerInfo::new(ServerCapabilities::builder().enable_tools().build())
            .with_instructions("Control the Husky desktop pet through the Tauri app HTTP control API.")
    }
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let server = PetControlServer::new();
    let transport = (tokio::io::stdin(), tokio::io::stdout());
    let running_server = server.serve(transport).await?;
    running_server.waiting().await?;
    Ok(())
}
