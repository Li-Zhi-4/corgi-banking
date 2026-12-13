export const dynamic = "force-dynamic";

/** Until B4 adds Supabase Auth, every role check that has no session lands here. */
export default function SignInPage() {
  return (
    <main className="mx-auto flex w-full max-w-lg flex-1 flex-col justify-center gap-3 p-8">
      <h1 className="text-xl font-semibold">Sign-in arrives in B4</h1>
      <p className="text-sm text-muted-foreground">
        Corgi Banking doesn&apos;t have sign-in yet, so there&apos;s nothing to show here.
      </p>
      {process.env.NODE_ENV === "development" ? (
        <p className="text-sm text-muted-foreground">
          Developing locally? Run <code className="font-mono">pnpm dev:local</code>: against the local test database it signs
          you in as a stand-in owner.
        </p>
      ) : null}
    </main>
  );
}
