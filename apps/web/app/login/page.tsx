"use client";
import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import {
  api,
  selectOrganization,
  setAccessToken,
  type AuthResult,
} from "../lib/api";
export default function LoginPage() {
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [idle, setIdle] = useState(false);
  const [organizationId, setOrganizationId] = useState<string | null>(null);
  const [employeeSignIn, setEmployeeSignIn] = useState(false);
  const [useCompanyCode, setUseCompanyCode] = useState(false);
  const [companyName, setCompanyName] = useState("");
  const [companyUnavailable, setCompanyUnavailable] = useState(false);
  useEffect(() => {
    const query = new URLSearchParams(window.location.search);
    const organizationId =
      query.get("organization") ??
      localStorage.getItem("allshops_last_organization");
    setIdle(query.get("reason") === "idle");
    if (
      organizationId &&
      /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(organizationId)
    ) {
      setOrganizationId(organizationId);
      setEmployeeSignIn(true);
      void api<{ name: string }>(`/organizations/${organizationId}/welcome`)
        .then(({ name }) => setCompanyName(name))
        .catch(() => setCompanyUnavailable(true));
    }
  }, []);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const useLinkedCompany = !!organizationId && !useCompanyCode;
    setLoading(true);
    setError("");
    const data = new FormData(event.currentTarget);
    try {
      const result = await api<AuthResult>("/auth/login", {
        method: "POST",
        body: JSON.stringify({
          ...(employeeSignIn
            ? {
                employeeNumber: data.get("employeeNumber"),
                ...(useLinkedCompany
                  ? { organizationId }
                  : { companyCode: data.get("companyCode") }),
              }
            : { email: data.get("email") }),
          password: data.get("password"),
        }),
      });
      setAccessToken(result.accessToken);
      const requested = result.signInOrganizationId ?? organizationId;
      if (
        requested &&
        result.user.memberships.some(
          (item) =>
            item.status === "ACTIVE" && item.organizationId === requested,
        )
      )
        selectOrganization(requested);
      if (result.user.mustChangePassword) {
        window.location.assign("/change-password");
        return;
      }
      const query = new URLSearchParams(window.location.search);
      const membership =
        result.user.memberships.find(
          (item) =>
            item.status === "ACTIVE" && item.organizationId === requested,
        ) ?? result.user.memberships.find((item) => item.status === "ACTIVE");
      if (membership) {
        selectOrganization(membership.organizationId);
        const employeeNotice = query.get("employeeNotice");
        if (
          membership.organizationId === requested &&
          employeeNotice &&
          /^[\da-f-]{36}$/i.test(employeeNotice)
        ) {
          window.location.assign(
            `/discipline?case=${encodeURIComponent(employeeNotice)}`,
          );
          return;
        }
        const cashierReady = [
          "catalogue.read",
          "sale.create",
          "payment.record",
        ].every((permission) => membership.permissions.includes(permission));
        window.location.assign(
          membership?.role === "LABOURER"
            ? "/employee-services"
            : cashierReady
              ? "/pos"
              : "/dashboard",
        );
      } else window.location.assign("/onboarding");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to sign in.");
    } finally {
      setLoading(false);
    }
  }
  return (
    <main className={idle ? "auth-page register-sign-in" : "auth-page"}>
      <form className="card form" onSubmit={submit}>
        <span className="eyebrow">
          {idle ? "AllShops · Staff access" : "Merchant access"}
        </span>
        <h1>{idle ? "Register locked" : "Welcome back"}</h1>
        {idle && <p>Sign in with your staff account to reopen the register.</p>}
        <label>
          Sign in with
          <select
            value={employeeSignIn ? "employee" : "email"}
            onChange={(event) => {
              setEmployeeSignIn(event.target.value === "employee");
              setError("");
            }}
          >
            <option value="email">Email address</option>
            <option value="employee">Employee number</option>
          </select>
        </label>
        {employeeSignIn ? (
          <>
            {organizationId && !useCompanyCode ? (
              <p className="muted">
                {companyName
                  ? `Signing in to ${companyName}`
                  : companyUnavailable
                    ? "Company name unavailable. Check that you opened your company’s link."
                    : "Loading your company…"}
              </p>
            ) : (
              <label>
                Company code
                <input
                  name="companyCode"
                  inputMode="numeric"
                  maxLength={3}
                  pattern="(?!0{1,3}$)[0-9]{1,3}"
                  required
                />
              </label>
            )}
            {organizationId && !idle && (
              <button
                type="button"
                className="link-button"
                onClick={() => {
                  setUseCompanyCode(!useCompanyCode);
                  setError("");
                }}
              >
                {useCompanyCode
                  ? "Use selected company"
                  : "Enter a different company code"}
              </button>
            )}
            <label>
              Employee number
              <input
                name="employeeNumber"
                required
                inputMode="numeric"
                pattern="(?!0000)[0-9]{4}"
                maxLength={4}
                autoComplete="username"
              />
            </label>
          </>
        ) : (
          <label>
            Email
            <input name="email" type="email" required autoComplete="email" />
          </label>
        )}
        <p className="auth-assist">
          <Link href="/forgot-password">Forgot password?</Link>
          {" · "}
          <Link href="/resend-activation">Resend activation</Link>
        </p>
        <label>
          Password
          <input
            name="password"
            type="password"
            required
            minLength={8}
            autoComplete="current-password"
          />
        </label>
        {error && <p className="error">{error}</p>}
        <button disabled={loading}>
          {loading ? "Signing in…" : "Sign in"}
        </button>
        <p>
          New to AllShops? <Link href="/register">Create an account</Link>
        </p>
      </form>
    </main>
  );
}
