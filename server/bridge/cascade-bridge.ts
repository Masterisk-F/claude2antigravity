import type { Cascade } from 'antigravity-client';
import type { SessionContext, BridgeMessage } from '../types.ts';
import { classifyError } from '../errors.ts';
import { SendUserCascadeMessageRequest } from 'antigravity-client/dist/src/gen/exa/language_server_pb/language_server_pb.js';
import {
  CascadeConfig,
  CascadePlannerConfig,
  CascadeToolConfig,
  GrepToolConfig,
  FindToolConfig,
  RunCommandToolConfig,
  CodeToolConfig,
  ViewFileToolConfig,
  ListDirToolConfig,
  CodeSearchToolConfig,
  InternalSearchToolConfig,
  KnowledgeBaseSearchToolConfig,
  SearchWebToolConfig,
  MemoryToolConfig,
  McpToolConfig,
  InvokeSubagentToolConfig,
  AntigravityBrowserToolConfig,
  TrajectorySearchToolConfig,
  ViewCodeItemToolConfig,
  CommandStatusToolConfig,
  TaskBoundaryToolConfig,
  FinishToolConfig,
  WorkspaceAPIToolConfig,
  NotebookEditToolConfig,
  GenerateImageToolConfig,
  AskQuestionToolConfig,
  SkillSearchToolConfig,
  ScheduleToolConfig,
  WriteToFileToolConfig,
  SuggestedResponseConfig,
  MqueryToolConfig,
  IntentToolConfig,
  BrowserSubagentToolConfig,
  NotifyUserConfig,
  ReadKnowledgeBaseItemToolConfig,
  AskPermissionToolConfig,
} from 'antigravity-client/dist/src/gen/exa/cortex_pb/cortex_pb.js';
import { Metadata, TextOrScopeItem, ModelOrAlias } from 'antigravity-client/dist/src/gen/exa/codeium_common_pb/codeium_common_pb.js';

const Events = {
  Text: 'text',
  Thinking: 'thinking',
  Interaction: 'interaction',
  StatusChange: 'statusChange',
  Error: 'error',
  Done: 'done',
};

/**
 * Build a CascadeToolConfig that disables all LS-native tools.
 * Only MCP tools are allowed (forceDisable: false).
 */
function createToolConfig(): CascadeToolConfig {
  return new CascadeToolConfig({
    // Tools with forceDisable: explicitly disabled
    grep:                    new GrepToolConfig({ forceDisable: true }),
    find:                    new FindToolConfig({ forceDisable: true }),
    runCommand:              new RunCommandToolConfig({ forceDisable: true }),
    code:                    new CodeToolConfig({ forceDisable: true }),
    viewFile:                new ViewFileToolConfig({ forceDisable: true }),
    listDir:                 new ListDirToolConfig({ forceDisable: true }),
    codeSearch:              new CodeSearchToolConfig({ forceDisable: true }),
    searchWeb:               new SearchWebToolConfig({ forceDisable: true }),
    memory:                  new MemoryToolConfig({ forceDisable: true }),
    trajectorySearch:        new TrajectorySearchToolConfig({ forceDisable: true }),
    writeToFile:             new WriteToFileToolConfig({ forceDisable: true }),
    suggestedResponse:       new SuggestedResponseConfig({ forceDisable: true }),
    mquery:                  new MqueryToolConfig({ forceDisable: true }),
    generateImage:           new GenerateImageToolConfig({ forceDisable: true }),
    // Tools with enabled flag: explicitly disabled
    invokeSubagent:          new InvokeSubagentToolConfig({ enabled: false }),
    antigravityBrowser:      new AntigravityBrowserToolConfig({ enabled: false }),
    notebookEdit:            new NotebookEditToolConfig({ enabled: false }),
    askQuestion:             new AskQuestionToolConfig({ enabled: false }),
    skillSearch:             new SkillSearchToolConfig({ enabled: false }),
    schedule:                new ScheduleToolConfig({ enabled: false }),
    readKnowledgeBaseItem:   new ReadKnowledgeBaseItemToolConfig({ enabled: false }),
    askPermission:           new AskPermissionToolConfig({ enabled: false }),
    // Tools without forceDisable — fill in dummy configs
    internalSearch:          new InternalSearchToolConfig(),
    knowledgeBaseSearch:     new KnowledgeBaseSearchToolConfig(),
    viewCodeItem:            new ViewCodeItemToolConfig(),
    commandStatus:           new CommandStatusToolConfig(),
    taskBoundary:            new TaskBoundaryToolConfig(),
    finish:                  new FinishToolConfig(),
    workspaceApi:            new WorkspaceAPIToolConfig(),
    intent:                  new IntentToolConfig(),
    browserSubagent:         new BrowserSubagentToolConfig(),
    notifyUser:              new NotifyUserConfig(),
    // Top-level switches
    disableSimpleResearchTools: true,
    // MCP: explicitly allowed
    mcp:                     new McpToolConfig({ forceDisable: false }),
  });
}

/**
 * Bridges between Cascade SDK events and our internal BridgeMessage protocol.
 */
export class CascadeBridge {
  async *startStream(
    session: SessionContext,
    text: string,
    model: string,
    allowedToolNames?: Set<string>,
    onInteractionRegistered?: (toolCallId: string, session: SessionContext) => void,
  ): AsyncGenerator<BridgeMessage, void, unknown> {
    const cascade = session.cascade as Cascade;
    if (!cascade || typeof cascade.on !== 'function') {
      throw new Error('Invalid cascade instance');
    }

    let hasError = false;
    let turnEnded = false;
    let hasSeenRunning = false;

    const queue: BridgeMessage[] = [];
    let waitResolve: (() => void) | null = null;

    function push(msg: BridgeMessage) {
      queue.push(msg);
      waitResolve?.();
      waitResolve = null;
    }

    const onText = (data: { text?: string; delta?: string }) => {
      const content = data.delta ?? data.text ?? '';
      if (content) push({ type: 'stream_event', content });
    };

    const onThinking = (data: { text?: string; delta?: string }) => {
      const content = data.delta ?? data.text ?? '';
      if (content) push({ type: 'thinking', content });
    };

    const onStatusChange = (data: { status?: string; previousStatus?: string }) => {
      if (data.status === 'running') hasSeenRunning = true;
      if (data.status === 'idle' && hasSeenRunning && !turnEnded && !hasError) {
        turnEnded = true;
        waitResolve?.();
        waitResolve = null;
      }
    };

    const onInteraction = (data: {
      type?: string;
      description?: string;
      stepIndex?: number;
      approve?: (scope?: string) => Promise<void>;
      deny?: () => Promise<void>;
      commandLine?: string;
      filePath?: string;
      url?: string;
    }) => {
      if (hasError || turnEnded) return;

      const stepIndex = data.stepIndex ?? 0;

      // Only proxy mcp interactions that match client-registered tools.
      const isAllowed = this.isAllowedInteraction(data, allowedToolNames);

      if (!isAllowed) {
        try { data.deny?.()?.catch?.(() => {}); } catch { /* ignore */ }
        return;
      }

      const mcpToolCall = (data as any).step?.value?.toolCall;
      const toolName = mcpToolCall?.name ?? 'unknown';
      let toolArgs: Record<string, unknown> = {};
      if (mcpToolCall?.argumentsJson) {
        try { toolArgs = JSON.parse(mcpToolCall.argumentsJson); } catch { /* ignore */ }
      }

      const toolCallId = `toolu_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

      session.pendingInteraction = {
        toolCallId,
        toolName,
        args: toolArgs,
        stepIndex,
        approve: () => (data.approve?.('once') ?? Promise.resolve()).catch(() => {}),
      };

      push({ type: 'tool_call', toolCallId, toolName, input: toolArgs });
      push({ type: 'turn_end', stopReason: 'tool_use' });

      turnEnded = true;
      hasSeenRunning = true;
      waitResolve?.();
      waitResolve = null;
    };

    const onError = (data: { error?: unknown; message?: string }) => {
      const err = classifyError(data.error ?? data.message ?? 'Unknown cascade error');
      push({ type: 'error', error: err });
      hasError = true;
    };

    (cascade as any).on(Events.Text, onText);
    (cascade as any).on(Events.Thinking, onThinking);
    (cascade as any).on(Events.StatusChange, onStatusChange);
    (cascade as any).on(Events.Interaction, onInteraction);
    (cascade as any).on(Events.Error, onError);

    try {
      const cascadeAny = cascade as any;
      const modelId = await cascadeAny.modelResolver?.(resolveModelValue(model));
      if (modelId === undefined) {
        throw new Error('Failed to resolve model ID');
      }

      const req = new SendUserCascadeMessageRequest({
        cascadeId: cascadeAny.cascadeId,
        metadata: new Metadata({
          apiKey: cascadeAny.apiKey ?? '',
          ideName: 'vscode',
          ideVersion: '1.107.0',
          extensionName: 'antigravity',
          extensionVersion: '0.2.0',
        }),
        items: [
          new TextOrScopeItem({
            chunk: { case: 'text', value: text },
          }),
        ],
        // KEY: use customAgentSpec with promptSectionCustomization to remove
        // 'subagents' and 'messaging' sections from the LS system prompt.
        // This prevents the model from even knowing about sub-agent capabilities.
        // The cascadeConfig is nested inside customAgentSpec (matching claude2gemini-cli).
        customAgentSpec: {
          promptSectionCustomization: {
            removePromptSections: [
              'web_application_development',
              'artifacts',
              'slash_commands',
              'planning_mode',
              'planning_mode_artifacts',
              'subagents',
              'messaging',
            ],
            replacePromptSections: [],
          },
          cascadeConfig: new CascadeConfig({
            plannerConfig: new CascadePlannerConfig({
              toolConfig: createToolConfig(),
              requestedModel: new ModelOrAlias({
                choice: { case: 'model', value: modelId },
              }),
            }),
          }),
        },
        messageOrigin: 2, // AGENT_MESSAGE_ORIGIN_SDK_EXECUTABLE
        blocking: false,
        clientType: 1, // IDE
      });

      await cascadeAny.lsClient?.sendUserCascadeMessage(req);

      while (true) {
        while (queue.length > 0) {
          const msg = queue.shift()!;
          yield msg;
          if (msg.type === 'error') return;
        }

        if (turnEnded) {
          if (!session.pendingInteraction) {
            yield { type: 'turn_end', stopReason: 'end_turn' };
          }
          return;
        }
        if (hasError) return;

        await new Promise<void>((resolve) => {
          if (queue.length > 0 || turnEnded || hasError) return void resolve();
          waitResolve = resolve;
        });
      }
    } finally {
      if (!session.pendingInteraction) {
        (cascade as any).off(Events.Text, onText);
        (cascade as any).off(Events.Thinking, onThinking);
        (cascade as any).off(Events.StatusChange, onStatusChange);
        (cascade as any).off(Events.Interaction, onInteraction);
        (cascade as any).off(Events.Error, onError);
      }
    }
  }

  async *resumeStream(session: SessionContext): AsyncGenerator<BridgeMessage, void, unknown> {
    const cascade = session.cascade as Cascade;
    if (!cascade || typeof cascade.on !== 'function') {
      throw new Error('Invalid cascade instance');
    }

    let hasError = false;
    let turnEnded = false;

    const queue: BridgeMessage[] = [];
    let waitResolve: (() => void) | null = null;

    function push(msg: BridgeMessage) {
      queue.push(msg);
      waitResolve?.();
      waitResolve = null;
    }

    const onText = (data: { text?: string; delta?: string }) => {
      const content = data.delta ?? data.text ?? '';
      if (content) push({ type: 'stream_event', content });
    };

    const onThinking = (data: { text?: string; delta?: string }) => {
      const content = data.delta ?? data.text ?? '';
      if (content) push({ type: 'thinking', content });
    };

    const onStatusChange = (data: { status?: string }) => {
      if (data.status === 'idle' && !turnEnded && !hasError) {
        turnEnded = true;
        waitResolve?.();
        waitResolve = null;
      }
    };

    const onError = (data: { error?: unknown; message?: string }) => {
      const err = classifyError(data.error ?? data.message ?? 'Unknown cascade error');
      push({ type: 'error', error: err });
      hasError = true;
    };

    (cascade as any).removeAllListeners(Events.Text);
    (cascade as any).removeAllListeners(Events.Thinking);
    (cascade as any).removeAllListeners(Events.StatusChange);
    (cascade as any).removeAllListeners(Events.Interaction);
    (cascade as any).removeAllListeners(Events.Error);

    (cascade as any).on(Events.Text, onText);
    (cascade as any).on(Events.Thinking, onThinking);
    (cascade as any).on(Events.StatusChange, onStatusChange);
    (cascade as any).on(Events.Error, onError);

    try {
      while (true) {
        while (queue.length > 0) {
          const msg = queue.shift()!;
          yield msg;
          if (msg.type === 'error') return;
        }

        if (turnEnded) {
          yield { type: 'turn_end', stopReason: 'end_turn' };
          return;
        }
        if (hasError) return;

        await new Promise<void>((resolve) => {
          if (queue.length > 0 || turnEnded || hasError) return void resolve();
          waitResolve = resolve;
        });
      }
    } finally {
      (cascade as any).removeAllListeners(Events.Text);
      (cascade as any).removeAllListeners(Events.Thinking);
      (cascade as any).removeAllListeners(Events.StatusChange);
      (cascade as any).removeAllListeners(Events.Interaction);
      (cascade as any).removeAllListeners(Events.Error);
      session.pendingInteraction = null;
    }
  }

  async *handleRequest(
    session: SessionContext,
    text: string,
    model: string,
    allowedToolNames?: Set<string>,
    onInteractionRegistered?: (toolCallId: string, session: SessionContext) => void,
  ): AsyncGenerator<BridgeMessage, void, unknown> {
    yield* this.startStream(session, text, model, allowedToolNames, onInteractionRegistered);
  }

  /**
   * Determine if an Interaction should be proxied to Claude Code.
   * Matches claude2gemini-cli's decideInteraction: allow mcp type,
   * "MCP Tool Interaction" description, or "Permission Needed: mcp on " prefix.
   * All other interactions are denied.
   */
  private isAllowedInteraction(
    data: { type?: string; description?: string },
    _allowedToolNames?: Set<string>,
  ): boolean {
    if (data.type === 'mcp') return true;
    const desc = data.description ?? '';
    if (desc === 'MCP Tool Interaction') return true;
    if (desc.startsWith('Permission Needed: mcp on ')) return true;
    return false;
  }
}

function resolveModelValue(model: string): string | number {
  const num = Number(model);
  if (!Number.isNaN(num) && model.trim() !== '') return num;
  return model;
}
