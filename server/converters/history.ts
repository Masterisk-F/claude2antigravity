import type { ClaudeMessage, ContentBlock, TextBlock, ImageBlock, DocumentBlock, ToolUseBlock, ToolResultBlock } from '../types.ts';

/**
 * Serialize Claude API messages to plain text for the LS.
 *
 * The LS cannot accept Claude-style structured messages — it needs flat text.
 * Past turns are serialized as:
 *   [User]: text
 *   [Assistant]: text
 *   [Tool 'name' returned]: result
 */
export function serializeHistory(messages: ClaudeMessage[]): string {
  if (messages.length === 0) return '';

  const parts: string[] = [];

  for (const msg of messages) {
    const content = typeof msg.content === 'string'
      ? msg.content
      : serializeBlocks(msg.content);

    switch (msg.role) {
      case 'user': {
        // Check if this is a tool result (hidden in user message)
        if (Array.isArray(msg.content)) {
          const toolResults = msg.content.filter((b): b is ToolResultBlock => b.type === 'tool_result');
          if (toolResults.length > 0) {
            for (const tr of toolResults) {
              parts.push(`[Tool returned]: ${tr.content}`);
            }
          } else {
            parts.push(`[User]: ${content}`);
          }
        } else {
          parts.push(`[User]: ${content}`);
        }
        break;
      }
      case 'assistant': {
        if (Array.isArray(msg.content)) {
          const toolUses = msg.content.filter((b): b is ToolUseBlock => b.type === 'tool_use');
          if (toolUses.length > 0) {
            for (const tu of toolUses) {
              parts.push(`[Assistant tool '${tu.name}']: ${JSON.stringify(tu.input)}`);
            }
          } else {
            parts.push(`[Assistant]: ${content}`);
          }
        } else {
          parts.push(`[Assistant]: ${content}`);
        }
        break;
      }
      case 'system':
        // System messages are handled separately via extractSystemPrompt
        break;
    }
  }

  return parts.join('\n') + '\n';
}

function serializeBlocks(blocks: ContentBlock[]): string {
  return blocks.map(serializeBlock).join('\n');
}

function serializeBlock(block: ContentBlock): string {
  switch (block.type) {
    case 'text':
      return block.text;
    case 'image':
      return `[Image: ${block.source.media_type}]`;
    case 'document':
      return `[Document: ${block.source.media_type}]`;
    case 'tool_use':
      return `[Tool call '${block.name}': ${JSON.stringify(block.input)}]`;
    case 'tool_result':
      return `[Tool result]: ${block.content}`;
    default:
      return '';
  }
}
