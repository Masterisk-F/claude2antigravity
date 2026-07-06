/**
 * Model name mapping and system prompt extraction.
 */

export function mapModelName(input: string): string {
  const lower = input.toLowerCase();

  // Pass through if it contains underscore (already an Antigravity model name)
  if (input.includes('_')) return input;

  if (lower.includes('opus')) return 'Claude_Opus_4.6_Thinking';
  if (lower.includes('sonnet')) return 'Claude_Sonnet_4.6_Thinking';
  if (lower.includes('haiku')) return 'Gemini_3.5_Flash_Low';
  if (lower.includes('gemini-pro')) return 'Gemini_3.1_Pro_High';
  if (lower.includes('gemini-flash') || lower === 'flash') return 'Gemini_3.5_Flash_High';

  return 'Gemini_3.5_Flash_High';
}

export interface SystemParam {
  system?: string | { text: string }[];
  messages: { role: string; content: unknown }[];
}

export function extractSystemPrompt(params: SystemParam): string {
  const parts: string[] = [];

  // Extract from system parameter
  if (typeof params.system === 'string') {
    parts.push(params.system);
  } else if (Array.isArray(params.system)) {
    parts.push(...params.system.map((s) => s.text));
  }

  // Extract from messages with role 'system'
  for (const msg of params.messages) {
    if (msg.role === 'system') {
      if (typeof msg.content === 'string') {
        parts.push(msg.content);
      }
    }
  }

  return parts.join('\n');
}
