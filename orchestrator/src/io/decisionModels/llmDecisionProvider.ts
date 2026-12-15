/**
 * @file orchestrator/src/io/decisionModels/llmDecisionProvider.ts
 * @stamp 2026-11-01
 * @architectural-role IO Wrapper — provider-neutral LLM-backed Decision Model adapter
 * @description
 * Implements the DecisionModelProvider contract over any chat transport by turning one
 * DecisionRequest into one constrained JSON request and strictly parsing the reply. Choice
 * questions get exactly one offered label; noul questions get a probability in [0,1]. Score
 * questions remain native-only, because a text model would have to fabricate a legend and
 * distribution. Every transport concern — auth, retry, streaming, metering — stays behind the
 * injected LlmProvider.
 *
 * @api-declaration
 * buildDecisionMessages(request), parseDecisionJson(raw, questions), createLlmDecisionProvider.
 *
 * @contract
 *   assertions:
 *     purity:          pure builders/parsers; createLlmDecisionProvider delegates provider IO
 *     state_ownership: []
 *     external_io:     [via the injected LlmProvider]
 */
import type { LlmMessage, LlmProvider } from '../llm/types.js';
import type {
  ChoiceQuestion,
  DecisionAnswer,
  DecisionModelProvider,
  DecisionModelProviderKind,
  DecisionQuestion,
  DecisionRequest,
  DecisionResult,
  NoulQuestion,
} from './types.js';

const SYSTEM_PROMPT = 'You are a strict decision engine. Answer every question in the request and return exactly one JSON object mapping each question name to its answer. A choice question\'s answer is the exact text of one offered alternative. A noul question\'s answer is a number from 0 to 1 giving the probability that the answer is true. Output only that JSON object: no prose, no explanation, no code fences, and no extra keys.';

function entryText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value === null || value === undefined) return '';
  return JSON.stringify(value);
}

function questionText(name: string, question: DecisionQuestion): string {
  if (question.type === 'choice') {
    const labels = Object.keys((question as ChoiceQuestion).criteria);
    const alternatives = labels.map((label) => `   - ${JSON.stringify(label)}: ${entryText((question as ChoiceQuestion).criteria[label])}`);
    return `- ${name}: ${entryText(question.instructions)}\n   Choose exactly one:\n${alternatives.join('\n')}`;
  }
  if (question.type === 'noul') {
    const criteria = (question as NoulQuestion).criteria;
    const trueText = criteria?.true ? ` True means: ${entryText(criteria.true)}` : '';
    const falseText = criteria?.false ? ` False means: ${entryText(criteria.false)}` : '';
    return `- ${name}: ${entryText(question.instructions)}\n   Answer with a probability from 0 to 1.${trueText}${falseText}`;
  }
  throw new Error(`Question "${name}" has type "${question.type}"; score questions are only supported by the native decisions transport`);
}

export function buildDecisionMessages(request: DecisionRequest): LlmMessage[] {
  const sections = Object.entries(request.questions).map(([name, question]) => questionText(name, question));
  const shape = Object.fromEntries(Object.entries(request.questions).map(([name, question]) => [
    name,
    question.type === 'noul' ? 0.0 : '<one offered label>',
  ]));
  return [
    { role: 'system', content: SYSTEM_PROMPT },
    {
      role: 'user',
      content: `State:\n${entryText(request.state)}\n\nQuestions:\n${sections.join('\n')}\n\nReturn exactly ${JSON.stringify(shape)}`,
    },
  ];
}

function stripCodeFence(raw: string): string {
  const text = raw.trim();
  if (!text.startsWith('```')) return text;
  return text.replace(/^```[a-zA-Z0-9]*\s*/, '').replace(/```\s*$/, '').trim();
}

export function parseDecisionJson(
  raw: string,
  questions: DecisionRequest['questions'],
): Record<string, DecisionAnswer> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripCodeFence(raw));
  } catch (err) {
    throw new Error(`Decision response is not valid JSON: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('Decision response must be one JSON object');
  }
  const values = parsed as Record<string, unknown>;
  const expected = Object.keys(questions);
  const extra = Object.keys(values).filter((key) => !expected.includes(key));
  if (extra.length) throw new Error(`Decision response returned unexpected decision(s): ${extra.join(', ')}`);
  const missing = expected.filter((key) => !(key in values));
  if (missing.length) throw new Error(`Decision response is missing decision(s): ${missing.join(', ')}`);

  const answers: Record<string, DecisionAnswer> = {};
  for (const key of expected) {
    const question = questions[key]!;
    const value = values[key];
    if (question.type === 'choice') {
      if (typeof value !== 'string' || !(value in (question as ChoiceQuestion).criteria)) {
        throw new Error(`Decision "${key}" must be exactly one of its offered labels`);
      }
      answers[key] = { type: 'choice', choice: value };
    } else if (question.type === 'noul') {
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) {
        throw new Error(`Decision "${key}" must be a probability between 0 and 1`);
      }
      answers[key] = { type: 'noul', noul: value };
    } else {
      throw new Error(`Decision "${key}" has type "score"; score questions are only supported by the native decisions transport`);
    }
  }
  return answers;
}

export function createLlmDecisionProvider(input: {
  llm: LlmProvider;
  model: string;
  providerKind: DecisionModelProviderKind;
}): DecisionModelProvider {
  return {
    async decide(request, options): Promise<DecisionResult> {
      const turn = await input.llm.complete(buildDecisionMessages(request), [], { signal: options?.signal });
      return {
        model: input.model,
        answers: parseDecisionJson(turn.message.content, request.questions),
        ...(turn.usage
          ? { usage: { input_tokens: turn.usage.promptTokens, output_tokens: turn.usage.completionTokens } }
          : {}),
      };
    },
  };
}
