import Link from "next/link";

export default async function StaffSignInLink({
  searchParams,
}: {
  searchParams: Promise<{ organization?: string | string[] }>;
}) {
  const { organization } = await searchParams;
  const valid =
    typeof organization === "string" &&
    /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(organization);
  const query = valid
    ? "?organization=" + encodeURIComponent(organization)
    : "";
  return (
    <main className="auth-page">
      <section className="card form">
        <h1>Staff sign-in</h1>
        {valid && (
          <a
            className="button-link"
            href={"allshops://account/sign-in" + query}
          >
            Open AllShops app
          </a>
        )}
        <Link className="button-link" href={"/login" + query}>
          Continue in browser
        </Link>
        {!valid && <p>Ask your employer for a current staff sign-in link.</p>}
      </section>
    </main>
  );
}
