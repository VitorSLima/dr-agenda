import * as Sentry from "@sentry/nextjs";
import { headers } from "next/headers";
import { createSafeActionClient } from "next-safe-action";

import { auth } from "@/lib/auth";
import { handleServerError } from "@/lib/handle-server-error";

export const actionClient = createSafeActionClient({ handleServerError });

export const protectedActionClient = actionClient.use(async ({ next }) => {
  const session = await auth.api.getSession({
    headers: await headers(),
  });
  if (!session?.user) {
    throw new Error("Unauthorized");
  }
  // Só o id interno: nunca e-mail, nome ou IP.
  Sentry.setUser({ id: session.user.id });
  return next({ ctx: { user: session.user } });
});

export const clinicActionClient = protectedActionClient.use(
  async ({ next, ctx }) => {
    if (!ctx.user.clinic) {
      throw new Error("Clinic not found");
    }
    return next({ ctx: { clinicId: ctx.user.clinic.id } });
  },
);
