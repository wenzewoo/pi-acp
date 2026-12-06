/**
 * Model-callable `ask` tool: put a question to the user and wait for an answer.
 *
 * Preferred transport is ACP form elicitation. Clients that do not implement it
 * fall back to `session/request_permission` for fixed choices; free-text asks
 * fail fast with an instruction instead of hanging on an unanswered request.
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
const MAX_OPTIONS = 8;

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
  ): Promise<CreateElicitationResponse> => {
    const request: CreateElicitationRequest = {
      mode: "form",
      sessionId: deps.sessionId(),
      message,
      requestedSchema: { type: "object", properties, required: Object.keys(properties) },
    };
    return deps.conn.createElicitation(request);
  };

  const choose = async (
    question: string,
    options: readonly string[],
  ): Promise<string | undefined> => {
    if (deps.formElicitation()) {
      const response = await elicit(question, {
        choice: {
          type: "string",
          // No title: the client already shows `message` as the prompt; repeating the
          // question as a field label renders it twice.
          oneOf: options.map((option, index) => ({
            const: `${CHOICE_PREFIX}${index}`,
            title: option,
          })),
        },
      });
      const value = acceptedContent(response)?.["choice"];
      if (typeof value !== "string" || !value.startsWith(CHOICE_PREFIX)) return undefined;
      return options[Number(value.slice(CHOICE_PREFIX.length))];
    }
    const permissionOptions: PermissionOption[] = options.map((name, index) => ({
      optionId: `${CHOICE_PREFIX}${index}`,
      name,
      kind: "allow_once",
    }));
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
    if (outcome.outcome !== "selected") return undefined;
    const index = Number(outcome.optionId.replace(CHOICE_PREFIX, ""));
    return Number.isInteger(index) ? options[index] : undefined;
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
      "Ask the user a question and wait for the answer. Pass options for a fixed choice, or omit them to request free text.",
    promptSnippet: "Ask the user a question and wait for the answer",
    promptGuidelines: [
      "Use ask when a decision or missing detail blocks progress; do not guess.",
      "Pass options when the answer is one of a few choices; omit options for free text.",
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
        const answer = await choose(params.question, options);
        if (answer === undefined) return cancelled();
        return textResult(`User answered: ${answer}`, { answer });
      } catch (error: unknown) {
        return textResult(`Question failed: ${errorMessage(error)}`);
      }
    },
  };
}
