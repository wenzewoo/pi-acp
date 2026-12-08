/**
 * Model-callable `ask` tool: put a question to the user and wait for an answer.
 *
 * Preferred transport is ACP form elicitation. Clients that do not implement it
 * fall back to `session/request_permission` for fixed choices; free-text asks
 * fail fast with an instruction instead of hanging on an unanswered request.
 *
 * Fixed choices are never a closed set: the form adds a text field next to the
 * options, and the permission fallback adds an "Other" button that tells the
 * model to re-ask for free text.
 *
 * A dismissed prompt is a cancel, not an answer: the turn ends instead of going
 * back to the model, which would be free to guess or ask again.
 */

import type {
  AgentSideConnection,
  CreateElicitationRequest,
  CreateElicitationResponse,
  ElicitationPropertySchema,
  PermissionOption,
} from "@agentclientprotocol/sdk";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { errorMessage } from "../log.ts";

export interface AskDeps {
  conn: Pick<AgentSideConnection, "createElicitation" | "requestPermission">;
  sessionId: () => string;
  formElicitation: () => boolean;
  /**
   * End the current turn after the user cancels the question. Must return
   * promptly: awaiting `abort()` here would wait on this tool call returning.
   */
  cancelTurn?: () => void;
}

const CHOICE_PREFIX = "choice-";
const OTHER_OPTION = "other";
const OTHER_LABEL = "Other (type your own answer)";
const MAX_OPTIONS = 8;

type ChoiceResult =
  | { type: "answer"; answer: string }
  | { type: "typed-unsupported" }
  | { type: "cancelled" };

const askParameters = Type.Object({
  question: Type.String({ description: "Question to show the user" }),
  options: Type.Optional(
    Type.Array(Type.String(), {
      description: `Fixed answers to choose from; omit to ask for free text (max ${MAX_OPTIONS})`,
    }),
  ),
});

function acceptedContent(response: CreateElicitationResponse): Record<string, unknown> | undefined {
  if (response.action !== "accept") return undefined;
  const content = (response as { content?: unknown }).content;
  return content !== null && typeof content === "object"
    ? (content as Record<string, unknown>)
    : {};
}

function textResult(
  text: string,
  details: Record<string, unknown> = {},
): {
  content: { type: "text"; text: string }[];
  details: Record<string, unknown>;
} {
  return { content: [{ type: "text", text }], details };
}

export function createAskTool(deps: AskDeps): ToolDefinition<typeof askParameters> {
  const elicit = (
    message: string,
    properties: Record<string, ElicitationPropertySchema>,
    required: string[] = Object.keys(properties),
  ): Promise<CreateElicitationResponse> => {
    const request: CreateElicitationRequest = {
      mode: "form",
      sessionId: deps.sessionId(),
      message,
      requestedSchema: { type: "object", properties, required },
    };
    return deps.conn.createElicitation(request);
  };

  const chooseByPermission = async (
    question: string,
    options: readonly string[],
  ): Promise<ChoiceResult> => {
    const permissionOptions: PermissionOption[] = options.map((name, index) => ({
      optionId: `${CHOICE_PREFIX}${index}`,
      name,
      kind: "allow_once",
    }));
    permissionOptions.push({ optionId: OTHER_OPTION, name: OTHER_LABEL, kind: "allow_once" });
    const response = await deps.conn.requestPermission({
      sessionId: deps.sessionId(),
      toolCall: {
        toolCallId: `pi-ask-${Date.now().toString(36)}`,
        title: question,
        kind: "other",
        status: "pending",
      },
      options: permissionOptions,
    });
    const outcome = response.outcome;
    if (outcome.outcome !== "selected") return { type: "cancelled" };
    // Buttons cannot carry typed input; the model re-asks for free text instead.
    if (outcome.optionId === OTHER_OPTION) return { type: "typed-unsupported" };
    const option = options[Number(outcome.optionId.slice(CHOICE_PREFIX.length))];
    return option === undefined ? { type: "cancelled" } : { type: "answer", answer: option };
  };

  const choose = async (question: string, options: readonly string[]): Promise<ChoiceResult> => {
    if (!deps.formElicitation()) return chooseByPermission(question, options);
    const response = await elicit(
      question,
      {
        choice: {
          type: "string",
          // No title: the client already shows `message` as the prompt; repeating the
          // question as a field label renders it twice.
          oneOf: [
            ...options.map((option, index) => ({
              const: `${CHOICE_PREFIX}${index}`,
              title: option,
            })),
            { const: OTHER_OPTION, title: OTHER_LABEL },
          ],
        },
        custom: {
          type: "string",
          title: "Your own answer",
          description: "Fill this in to answer in your own words; it overrides the choice above.",
        },
      },
      ["choice"],
    );
    const content = acceptedContent(response);
    const custom = content?.["custom"];
    if (typeof custom === "string" && custom.trim() !== "")
      return { type: "answer", answer: custom.trim() };
    const value = content?.["choice"];
    if (typeof value !== "string" || !value.startsWith(CHOICE_PREFIX)) return { type: "cancelled" };
    const option = options[Number(value.slice(CHOICE_PREFIX.length))];
    return option === undefined ? { type: "cancelled" } : { type: "answer", answer: option };
  };

  const askFreeText = async (question: string): Promise<string | undefined> => {
    const response = await elicit(question, { answer: { type: "string", title: "Answer" } });
    const value = acceptedContent(response)?.["answer"];
    return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
  };

  return {
    name: "ask",
    label: "Ask",
    description:
      "Ask the user a question and wait for the answer. Pass options to offer fixed choices; the user can still type an answer of their own. Omit options to ask for free text only.",
    promptSnippet: "Ask the user a question and wait for the answer",
    promptGuidelines: [
      "Use ask when a decision or missing detail blocks progress; do not guess.",
      "Pass options when the answer is one of a few choices; the user may still type their own answer, so do not treat the options as exhaustive.",
      "Omit options only when no fixed choices make sense.",
      "Do not use ask for approval to run a command; the client already prompts for that.",
    ],
    parameters: askParameters,
    async execute(_toolCallId, params) {
      const options = (params.options ?? [])
        .map((option) => option.trim())
        .filter((option) => option !== "");
      const cancelled = () => {
        deps.cancelTurn?.();
        return textResult("The user cancelled the question.", { cancelled: true });
      };
      try {
        if (options.length === 0) {
          if (!deps.formElicitation())
            return textResult(
              "The client cannot ask free-text questions. Ask the user directly in your reply, or pass options to offer a fixed choice.",
            );
          const answer = await askFreeText(params.question);
          if (answer === undefined) return cancelled();
          return textResult(`User answered: ${answer}`, { answer });
        }
        if (options.length > MAX_OPTIONS) {
          return textResult(`At most ${MAX_OPTIONS} options are allowed, got ${options.length}.`);
        }
        const result = await choose(params.question, options);
        if (result.type === "typed-unsupported")
          return textResult(
            "The client cannot collect a typed answer in a fixed-choice prompt. Ask the user again with ask and no options to request free text.",
          );
        if (result.type === "cancelled") return cancelled();
        return textResult(`User answered: ${result.answer}`, { answer: result.answer });
      } catch (error: unknown) {
        return textResult(`Question failed: ${errorMessage(error)}`);
      }
    },
  };
}
