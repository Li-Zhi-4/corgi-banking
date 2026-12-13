import { redirect } from "next/navigation";
import { SignInForm } from "@/components/auth/sign-in-form";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { HOME_BY_ROLE, resolveSession } from "@/lib/auth/session";

export const dynamic = "force-dynamic";

export default async function SignInPage() {
  const session = await resolveSession();
  if (session) redirect(HOME_BY_ROLE[session.role]);
  return (
    <main className="mx-auto flex w-full max-w-sm flex-1 flex-col justify-center p-8">
      <Card>
        <CardHeader>
          <CardTitle>Sign in to Corgi Banking</CardTitle>
          <CardDescription>Business owners land on their account; ops reviewers on the ops console.</CardDescription>
        </CardHeader>
        <CardContent>
          <SignInForm />
        </CardContent>
      </Card>
    </main>
  );
}
