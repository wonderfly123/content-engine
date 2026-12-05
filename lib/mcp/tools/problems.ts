/**
 * report_problem: how a teammate's Claude Code tells Nekter that something broke (setup, an upload, ffmpeg, a tool
 * error it could not get past). It sits behind no workspace switch: a person who can do nothing else must still be
 * able to say why. It needs only a signed-in connector user with a home workspace, like whoami. The report is
 * redacted and stored in `editor_errors` for the platform admin (Admin > Problems).
 */
import { z } from "zod";
import { DETAIL_MAX, PROBLEM_STAGES, SUMMARY_MAX, submitProblem } from "../problems";
import { brandLookupFor, dbProblemStore } from "../problems-store";
import { defineTool } from "../registry";

export const reportProblem = defineTool({
  name: "report_problem",
  title: "Report a problem to Nekter",
  description:
    "Tell Nekter something went wrong while editing: a setup step, an upload, ffmpeg or a tool error you could not get past after one sensible retry. " +
    "Send the stage, a one-sentence summary, the exact error text (the last 40 lines at most) and small context (command or tool name, exit code, OS). " +
    "Never send file contents, credentials or environment variables. Secrets and home folders are stripped on arrival. Works for any signed-in user. At most 30 reports an hour.",
  mode: "write",
  minRole: "viewer",
  input: {
    stage: z.enum(PROBLEM_STAGES).describe("Where it broke: setup, footage, edit, render, upload, review or other."),
    summary: z.string().trim().min(1).max(SUMMARY_MAX).describe("One sentence on what failed."),
    detail: z.string().optional().describe(`The exact error text, last 40 lines at most. Cut to ${DETAIL_MAX} characters.`),
    brand: z.string().optional().describe("The brand's slug or id, if the problem is about one. Left out of the report if it is not one you can reach."),
    context: z.record(z.unknown()).optional().describe("Small facts: tool or command name, exit code, OS. About 4 KB at most."),
  },
  handler: async (args, ctx) =>
    submitProblem(dbProblemStore, brandLookupFor(ctx.user.userId), { userId: ctx.user.userId, workspaceId: ctx.workspaceId }, args),
});

export const problemTools = [reportProblem];
