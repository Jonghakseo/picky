/** The AI accounts, the system's permissions, and first-run setup. The topics `accounts`, `permissions` and `onboarding` show what came of each. */
import { z } from "zod";
import { ACCOUNT_PROVIDERS, AccountProblem } from "../fold/accounts";
import type { CommandName } from "../page/protocol";
import { CommandRefusal, Id, Nothing, type CommandContext, type Row, type Rows } from "./context";

const Provider = z.enum(ACCOUNT_PROVIDERS);
const OnProvider = z.object({ provider: Provider });
type PlainStep = Exclude<Extract<CommandName, `onboarding.${string}`>, "onboarding.openSample">;

async function done(work: Promise<void>): Promise<null> {
  try {
    await work;
  } catch (error) {
    throw error instanceof AccountProblem ? new CommandRefusal(error.code, error.detail) : error;
  }
  return null;
}

const step = <N extends PlainStep>(act: (context: CommandContext) => void): Row<N> => ({
  args: Nothing,
  run: async (_args, context) => {
    act(context);
    return null;
  },
});

export const ACCOUNT_ROWS: Rows<Extract<CommandName, `accounts.${string}` | `permissions.${string}` | `onboarding.${string}`>> = {
  "accounts.refresh": {
    args: z.object({ provider: Provider.optional() }),
    run: ({ provider }, { accounts }) => done(provider ? accounts.refresh(provider) : accounts.refreshAll()),
  },
  "accounts.signIn": {
    args: OnProvider.extend({ method: z.enum(["browser", "deviceCode"]).optional(), accountId: Id.optional() }),
    run: ({ provider, ...how }, { accounts }) => done(accounts.signIn(provider, how)),
  },
  "accounts.cancelSignIn": {
    args: OnProvider,
    run: async ({ provider }, { accounts }) => {
      accounts.cancelSignIn(provider);
      return null;
    },
  },
  "accounts.reopenSignIn": {
    args: OnProvider,
    run: async ({ provider }, { accounts }) => {
      accounts.reopenSignIn(provider);
      return null;
    },
  },
  "accounts.signOut": { args: OnProvider.extend({ accountId: Id.optional() }), run: ({ provider, accountId }, { accounts }) => done(accounts.signOut(provider, accountId)) },
  "accounts.switch": { args: OnProvider.extend({ accountId: Id }), run: ({ provider, accountId }, { accounts }) => done(accounts.switchTo(provider, accountId)) },
  "accounts.rename": { args: OnProvider.extend({ accountId: Id, name: z.string().max(200) }), run: ({ provider, accountId, name }, { accounts }) => done(accounts.rename(provider, accountId, name)) },
  "permissions.request": {
    args: z.object({ id: z.enum(["microphone", "accessibility", "screenRecording", "browserContent"]) }),
    run: async ({ id }, { shell, permissions }) => {
      if (!shell) throw new CommandRefusal("noShell", "This needs the Picky app.");
      await permissions.request(id);
      return null;
    },
  },
  "onboarding.checkModels": step(({ onboarding }) => onboarding.checkModels()),
  "onboarding.confirmPermissions": step(({ onboarding }) => onboarding.steps.confirmPermissions()),
  "onboarding.openSample": {
    args: z.object({ isRetry: z.boolean().optional() }),
    run: async ({ isRetry = false }, { onboarding }) => {
      await onboarding.openSample(isRetry);
      return null;
    },
  },
  "onboarding.finish": step(({ onboarding }) => onboarding.steps.finish()),
  "onboarding.retrySave": step(({ onboarding }) => onboarding.steps.retrySave()),
  "onboarding.continueUnsaved": step(({ onboarding }) => onboarding.steps.acknowledgeSaveFailure()),
  "onboarding.continueLater": step(({ onboarding }) => onboarding.steps.endRepair()),
};
