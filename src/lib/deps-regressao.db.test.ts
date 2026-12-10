import { beforeAll, describe, expect, it, vi } from "vitest";

// Regressões do upgrade (better-auth 1.7, drizzle-orm 0.45, next 15.5) contra Postgres real.
// Só roda com TEST_DATABASE_URL (banco descartável). Sem ela, é pulado e nunca toca no DATABASE_URL.
const TEST_DB_URL = process.env.TEST_DATABASE_URL;

const state = vi.hoisted(() => ({ headers: new Headers() }));
vi.mock("next/headers", () => ({ headers: async () => state.headers }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));

type Dyn = {
  db: typeof import("@/db").db;
  schema: typeof import("@/db/schema");
  auth: typeof import("@/lib/auth").auth;
  deleteDoctor: typeof import("@/actions/delete-doctor").deleteDoctor;
  getDashboard: typeof import("@/app/(protected)/dashboard/_data/get-dashboard").getDashboard;
  DEFAULT_MSG: string;
};

async function signUp(app: Dyn, email: string) {
  const res = await app.auth.api.signUpEmail({
    body: { email, password: "senha-segura-123", name: email.split("@")[0]! },
    asResponse: true,
  });
  const body = (await res.json()) as { user?: { id: string }; message?: string };
  if (!body.user) {
    throw new Error(`signUp falhou: HTTP ${res.status} ${body.message ?? ""}`);
  }
  const cookie = res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
  return { userId: body.user.id, cookie };
}

describe.skipIf(!TEST_DB_URL)("regressão do upgrade com Postgres real", () => {
  let app: Dyn;

  beforeAll(async () => {
    // Trava: o teste faz TRUNCATE. Recusa qualquer URL cujo banco não pareça descartável.
    const dbName = new URL(TEST_DB_URL!).pathname.replace(/^\//, "");
    if (!/(test|qa)/i.test(dbName)) {
      throw new Error(`TEST_DATABASE_URL aponta para "${dbName}", que não parece banco de teste. Abortando.`);
    }
    process.env.DATABASE_URL = TEST_DB_URL!;
    vi.stubEnv("BETTER_AUTH_SECRET", "x".repeat(40));
    vi.stubEnv("BETTER_AUTH_URL", "http://localhost:3000");
    const [{ db }, schema, { auth }, { deleteDoctor }, dash, { DEFAULT_SERVER_ERROR_MESSAGE }] =
      await Promise.all([
        import("@/db"),
        import("@/db/schema"),
        import("@/lib/auth"),
        import("@/actions/delete-doctor"),
        import("@/app/(protected)/dashboard/_data/get-dashboard"),
        import("next-safe-action"),
      ]);
    app = {
      db,
      schema,
      auth,
      deleteDoctor,
      getDashboard: dash.getDashboard,
      DEFAULT_MSG: DEFAULT_SERVER_ERROR_MESSAGE,
    };
    // Banco limpo a cada rodada: só tabelas do próprio teste.
    await app.db.execute(
      `truncate table appointments, patients, doctors, users_to_clinics, clinics, sessions, accounts, verifications, users restart identity cascade`,
    );
  });

  describe("better-auth 1.7 + customSession + Drizzle 0.45", () => {
    it("cadastro cria sessão; getSession sem clínica devolve plan null e clinic undefined", async () => {
      const { cookie } = await signUp(app, "sessao@example.test");
      const session = await app.auth.api.getSession({ headers: new Headers({ cookie }) });
      expect(session?.user.email).toBe("sessao@example.test");
      expect(session?.user.plan).toBeNull();
      expect(session?.user.clinic).toBeUndefined();
    });

    it("com clínica e plano no banco, customSession devolve plan e clinic", async () => {
      const { userId, cookie } = await signUp(app, "clinica@example.test");
      const [clinic] = await app.db
        .insert(app.schema.clinicsTable)
        .values({ name: "Clínica Teste" })
        .returning();
      await app.db
        .insert(app.schema.usersToClinicsTable)
        .values({ userId, clinicId: clinic!.id });
      await app.db
        .update(app.schema.usersTable)
        .set({ plan: "essential" })
        .where(
          (await import("drizzle-orm")).eq(app.schema.usersTable.id, userId),
        );
      const session = await app.auth.api.getSession({ headers: new Headers({ cookie }) });
      expect(session?.user.plan).toBe("essential");
      expect(session?.user.clinic).toEqual({ id: clinic!.id, name: "Clínica Teste" });
    });

    it("senha errada é rejeitada (não cria sessão)", async () => {
      await signUp(app, "senha@example.test");
      await expect(
        app.auth.api.signInEmail({
          body: { email: "senha@example.test", password: "errada-errada-1" },
        }),
      ).rejects.toThrow();
    });
  });

  describe("guards de actions (protectedActionClient / clinicActionClient)", () => {
    async function setupTwoClinics() {
      const tag = Math.random().toString(36).slice(2, 10);
      const a = await signUp(app, `clinicaA-${tag}@example.test`);
      const b = await signUp(app, `clinicaB-${tag}@example.test`);
      const [clinicA] = await app.db.insert(app.schema.clinicsTable).values({ name: "A" }).returning();
      const [clinicB] = await app.db.insert(app.schema.clinicsTable).values({ name: "B" }).returning();
      await app.db.insert(app.schema.usersToClinicsTable).values([
        { userId: a.userId, clinicId: clinicA!.id },
        { userId: b.userId, clinicId: clinicB!.id },
      ]);
      const [doctorB] = await app.db
        .insert(app.schema.doctorsTable)
        .values({
          clinicId: clinicB!.id,
          name: "Dr. B",
          availableFromWeekDay: 1,
          availableToWeekDay: 5,
          availableFromTime: "08:00:00",
          availableToTime: "18:00:00",
          specialty: "Clínica geral",
          appointmentPriceInCents: 10000,
        })
        .returning();
      const [doctorA] = await app.db
        .insert(app.schema.doctorsTable)
        .values({
          clinicId: clinicA!.id,
          name: "Dr. A",
          availableFromWeekDay: 1,
          availableToWeekDay: 5,
          availableFromTime: "08:00:00",
          availableToTime: "18:00:00",
          specialty: "Clínica geral",
          appointmentPriceInCents: 10000,
        })
        .returning();
      return { a, b, clinicA: clinicA!, clinicB: clinicB!, doctorA: doctorA!, doctorB: doctorB! };
    }

    async function doctorExists(id: string) {
      const { eq } = await import("drizzle-orm");
      const rows = await app.db
        .select({ id: app.schema.doctorsTable.id })
        .from(app.schema.doctorsTable)
        .where(eq(app.schema.doctorsTable.id, id));
      return rows.length === 1;
    }

    it("sem sessão: a action é recusada com mensagem genérica e nada é apagado", async () => {
      const { doctorB } = await setupTwoClinics();
      state.headers = new Headers();
      const res = await app.deleteDoctor({ id: doctorB.id });
      expect(res.serverError).toBe(app.DEFAULT_MSG);
      expect(await doctorExists(doctorB.id)).toBe(true);
    });

    it("usuário sem clínica: recusado com mensagem genérica", async () => {
      const { doctorA } = await setupTwoClinics();
      const semClinica = await signUp(app, `semclinica-${Math.random().toString(36).slice(2, 10)}@example.test`);
      state.headers = new Headers({ cookie: semClinica.cookie });
      const res = await app.deleteDoctor({ id: doctorA.id });
      expect(res.serverError).toBe(app.DEFAULT_MSG);
      expect(await doctorExists(doctorA.id)).toBe(true);
    });

    it("isolamento: clínica A não apaga médico da clínica B", async () => {
      const { a, doctorB } = await setupTwoClinics();
      state.headers = new Headers({ cookie: a.cookie });
      const res = await app.deleteDoctor({ id: doctorB.id });
      expect(res.serverError).toBe(app.DEFAULT_MSG);
      expect(await doctorExists(doctorB.id)).toBe(true);
    });

    it("caminho feliz: clínica A apaga o próprio médico (Drizzle delete + returning)", async () => {
      const { a, doctorA } = await setupTwoClinics();
      state.headers = new Headers({ cookie: a.cookie });
      const res = await app.deleteDoctor({ id: doctorA.id });
      expect(res.serverError).toBeUndefined();
      expect(await doctorExists(doctorA.id)).toBe(false);
    });
  });

  describe("dashboard com Drizzle 0.45 (relational query + count)", () => {
    it("soma só da clínica pedida, sem somar a outra clínica no mesmo dia", async () => {
      const [clinicA] = await app.db.insert(app.schema.clinicsTable).values({ name: "DashA" }).returning();
      const [clinicB] = await app.db.insert(app.schema.clinicsTable).values({ name: "DashB" }).returning();
      const mkDoctor = (clinicId: string) =>
        app.db
          .insert(app.schema.doctorsTable)
          .values({
            clinicId,
            name: "D",
            availableFromWeekDay: 1,
            availableToWeekDay: 5,
            availableFromTime: "08:00:00",
            availableToTime: "18:00:00",
            specialty: "Geral",
            appointmentPriceInCents: 1,
          })
          .returning()
          .then((r) => r[0]!);
      const mkPatient = (clinicId: string) =>
        app.db
          .insert(app.schema.patientsTable)
          .values({ clinicId, name: "P", email: "p@example.test", phoneNumber: "11999999999", sex: "female" })
          .returning()
          .then((r) => r[0]!);
      const dA = await mkDoctor(clinicA!.id);
      const dB = await mkDoctor(clinicB!.id);
      const pA = await mkPatient(clinicA!.id);
      const pB = await mkPatient(clinicB!.id);
      const day = new Date("2026-12-10T12:00:00Z");
      await app.db.insert(app.schema.appointmentsTable).values([
        { clinicId: clinicA!.id, doctorId: dA.id, patientId: pA.id, date: day, appointmentPriceInCents: 10000 },
        { clinicId: clinicB!.id, doctorId: dB.id, patientId: pB.id, date: day, appointmentPriceInCents: 777777 },
      ]);

      const out = await app.getDashboard({
        clinicId: clinicA!.id,
        from: "2026-12-10",
        to: "2026-12-10",
      });
      expect(out.totalRevenue).toBe(10000);
      expect(out.totalAppointments).toBe(1);
      expect(out.totalPatients).toBe(1);
      expect(out.totalDoctors).toBe(1);
    });
  });
});
