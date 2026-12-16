// Generated from contract.json by test/generate.ts. Rebuild at every pin change.
import type { AskLimits } from "@keel-kit/agent-contract";
import type { Json } from "@keel-kit/base";
export const ASK_LIMITS: AskLimits = {
  questions: 4,
  optionsMin: 2,
  optionsMax: 4,
  header: 12,
  question: 200,
  label: 60,
  preview: 2000,
};
export const CONTROL_SUBTYPES = [
  "apply_flag_settings",
  "cancel_async_message",
  "file_suggestions",
  "generate_session_title",
  "get_binary_version",
  "get_context_usage",
  "get_hooks_listing",
  "get_memory_dialog",
  "get_plan",
  "get_sandbox_dialog",
  "get_session_cost",
  "get_settings",
  "get_skills_dialog",
  "get_status",
  "get_task_output",
  "get_usage",
  "get_workspace_diff",
  "initialize",
  "interrupt",
  "list_models",
  "list_permission_rules",
  "mcp_message",
  "mcp_reconnect",
  "mcp_set_servers",
  "mcp_status",
  "mcp_toggle",
  "reload_output_styles",
  "reload_plugins",
  "reload_skills",
  "rename_session",
  "rewind_files",
  "set_cwd",
  "set_max_thinking_tokens",
  "set_model",
  "set_permission_mode",
  "side_question",
  "stop_task",
] as const;
export interface ClaudeControlMap {
  apply_flag_settings: { req: { settings: Json }; res: Json };
  cancel_async_message: { req: { message_uuid: string }; res: { cancelled?: Json } };
  file_suggestions: { req: { query: string }; res: { cwd?: Json; suggestions?: Json } };
  generate_session_title: { req: { description: string; persist: boolean }; res: { title?: Json } };
  get_binary_version: {
    req: Record<string, never>;
    res: { buildTime?: Json; oldestDesktopSdk?: Json; version?: Json };
  };
  get_context_usage: {
    req: { detail?: "summary" | "full" };
    res: {
      agents?: Json;
      apiUsage?: Json;
      autoCompactThreshold?: Json;
      autocompactSource?: Json;
      categories?: Json;
      coldResumeQuota?: Json;
      gridRows?: Json;
      isAutoCompactEnabled?: Json;
      maxTokens?: Json;
      mcpInstructions?: Json;
      mcpTools?: Json;
      memoryFiles?: Json;
      messageBreakdown?: Json;
      model?: Json;
      percentage?: Json;
      rawMaxTokens?: Json;
      skills?: Json;
      slashCommands?: Json;
      totalTokens?: Json;
    };
  };
  get_hooks_listing: {
    req: Record<string, never>;
    res: { eventCatalog?: Json; events?: Json; hooks?: Json; policy?: Json };
  };
  get_memory_dialog: {
    req: Record<string, never>;
    res: { auto_dream?: Json; auto_memory?: Json; files?: Json; folders?: Json };
  };
  get_plan: { req: Record<string, never>; res: { exists?: Json } };
  get_sandbox_dialog: {
    req: Record<string, never>;
    res: {
      auto_allow_available?: Json;
      dependencies?: Json;
      enabled?: Json;
      enabled_in_settings?: Json;
      excluded_commands?: Json;
      locked?: Json;
      mode?: Json;
      no_sandbox_allowed?: Json;
      overrides_locked?: Json;
      policy_origins?: Json;
      restrictions?: Json;
      supported?: Json;
      unsandboxed_fallback?: Json;
    };
  };
  get_session_cost: { req: Record<string, never>; res: { text?: Json } };
  get_settings: {
    req: Record<string, never>;
    res: { applied?: Json; effective?: Json; sources?: Json };
  };
  get_skills_dialog: { req: Record<string, never>; res: { skills?: Json } };
  get_status: { req: Record<string, never>; res: { sections?: Json } };
  get_task_output: { req: { task_id: string }; res: Json };
  get_usage: {
    req: { skip_behaviors?: boolean };
    res: {
      behaviors?: Json;
      rate_limits?: Json;
      rate_limits_available?: Json;
      session?: Json;
      subscription_type?: Json;
    };
  };
  get_workspace_diff: { req: Record<string, never>; res: { diff?: Json; noDiffReason?: Json } };
  initialize: {
    req: {
      hooks?: Json;
      sdkMcpServers?: string[];
      agents?: Json;
      sdkMcpServerConfigs?: Json;
      sdkMcpServerManifests?: Json;
      sdkMcpServerManifestsOrigin?: "host_per_send";
      jsonSchema?: Json;
      systemPrompt?: string[];
      appendSystemPrompt?: string;
      systemPromptSnapshot?: boolean;
      planModeInstructions?: string;
      toolAliases?: Json;
      excludeDynamicSections?: boolean;
      title?: string;
      skills?: string[];
      promptSuggestions?: boolean;
      agentProgressSummaries?: boolean;
      forwardSubagentText?: boolean;
      supportedDialogKinds?: string[];
      perTaskStopAffordance?: boolean;
      plugins?: Json;
      mcpServers?: Json;
    };
    res: {
      commands?: Json;
      agents?: Json;
      output_style?: Json;
      available_output_styles?: Json;
      models?: Json;
      account?: Json;
      hooks_applied?: Json;
      plugins_applied?: Json;
      sdk_mcp_manifests_parked?: Json;
      fast_mode_state?: Json;
      fast_mode_disabled_reason?: Json;
      mcp_servers_applied?: Json;
    };
  };
  interrupt: {
    req: { send_now?: boolean; message_uuid?: string; cancel_queued?: boolean };
    res: Json;
  };
  list_models: { req: Record<string, never>; res: { models?: Json } };
  list_permission_rules: { req: Record<string, never>; res: { state?: Json } };
  mcp_message: { req: { server_name: string; message: Json }; res: Json };
  mcp_reconnect: { req: { serverName: string }; res: Json };
  mcp_set_servers: { req: { servers: Json }; res: Json };
  mcp_status: { req: Record<string, never>; res: { mcpServers?: Json } };
  mcp_toggle: { req: { serverName: string; enabled: boolean }; res: Json };
  reload_output_styles: { req: Record<string, never>; res: { available_output_styles?: Json } };
  reload_plugins: {
    req: { hold_on_cache_impact?: boolean };
    res: { agents?: Json; commands?: Json; error_count?: Json; mcpServers?: Json; plugins?: Json };
  };
  reload_skills: { req: Record<string, never>; res: { skills?: Json } };
  rename_session: {
    req: { title: string; source?: "remote" | "host"; session_id?: string };
    res: Json;
  };
  rewind_files: {
    req: { user_message_id: string; dry_run?: boolean };
    res: { canRewind?: Json; error?: Json };
  };
  set_cwd: {
    req: { cwd: string };
    res: { changed?: Json; cwd?: Json; status?: Json; transcript_relocated?: Json };
  };
  set_max_thinking_tokens: {
    req: {
      max_thinking_tokens?: number | null;
      thinking_display?: "summarized" | "omitted" | "highlights" | null;
    };
    res: Json;
  };
  set_model: { req: { model?: string | null }; res: { model?: Json } };
  set_permission_mode: { req: { mode: string }; res: Json };
  side_question: {
    req: { question: string; history?: Json };
    res: { response?: Json; synthetic?: Json };
  };
  stop_task: { req: { task_id: string }; res: Json };
}
