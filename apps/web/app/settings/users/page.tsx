"use client";
import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import { AppShell } from "../../components/app-shell";
import { api, selectedOrganization, type CurrentUser } from "../../lib/api";
import type { Staff } from "../../lib/phase5";
interface Role {
  id: string;
  name: string;
  code: string;
  permissions: { permission: { code: string } }[];
}
interface Branch {
  id: string;
  name: string;
  code: string;
}
interface Member {
  id: string;
  employeeNumber: string;
  branchId: string | null;
  status: string;
  user: { id: string; name: string; email: string; status: string };
  role: { id: string; name: string; code: string };
  branch: Branch | null;
}
interface InvitationResult {
  invitationRequired: boolean;
  employeeNumber?: string;
  invitationToken?: string;
  expiresAt?: string;
  emailDelivery?: "SENT" | "FAILED" | "NOT_CONFIGURED" | "EXISTING_ACCOUNT";
}
const branchRoles = new Set([
  "BRANCH_MANAGER",
  "POS_SUPERVISOR",
  "CASHIER",
  "SERVICE_STAFF",
  "LABOURER",
]);
const organizationRoles = new Set(["HR_MANAGER", "PRODUCTION_ENGINEER"]);
const roleGuidance: Record<string, string> = {
  OWNER: "Full control, ownership, security and subscription billing.",
  ADMIN: "Full administration except owner-only billing control.",
  HR_MANAGER:
    "All branches. Manages staff, leave, attendance, overtime, training and HR cases. Prepares payroll for separate approval.",
  MANAGER: "Business-wide operations, people, stock, reports and recovery.",
  BRANCH_MANAGER: "Manager capabilities constrained to one assigned branch.",
  POS_SUPERVISOR:
    "POS operations, discounts, credit and audited error recovery.",
  CASHIER: "Branch POS, receipts, held sales and customer capture only.",
  INVENTORY_MANAGER: "Catalogue, purchasing, stock movement and valuation.",
  PRODUCTION_ENGINEER:
    "All branches. Edit mixing recipes and run production batches.",
  QUALITY_REVIEWER:
    "Review and release batches, manage excise stamps, and handle recalls.",
  ACCOUNTANT:
    "Financial records, balances, costs and reports without POS control.",
  LABOURER: "Own leave requests, payslips, HR documents and assigned training.",
  SERVICE_STAFF: "Assigned appointments and own commissions.",
  AUDITOR: "Read-only operational, financial and audit visibility.",
};
export default function UserSettingsPage() {
  const [members, setMembers] = useState<Member[]>([]);
  const [roles, setRoles] = useState<Role[]>([]);
  const [branches, setBranches] = useState<Branch[]>([]);
  const [permissions, setPermissions] = useState<string[]>([]);
  const [message, setMessage] = useState("");
  const [staffCompanyCode, setStaffCompanyCode] = useState<number>();
  const [staffLinkCopied, setStaffLinkCopied] = useState(false);
  const [inviteProfile, setInviteProfile] = useState<Staff>();
  const organizationId = selectedOrganization();
  useEffect(() => {
    void load();
  }, [organizationId]);
  async function load() {
    if (!organizationId) {
      window.location.assign("/onboarding");
      return;
    }
    try {
      const [memberRows, roleRows, branchRows, me, company] = await Promise.all(
        [
          api<Member[]>(`/organizations/${organizationId}/users`),
          api<Role[]>(`/organizations/${organizationId}/roles`),
          api<Branch[]>(`/organizations/${organizationId}/branches`),
          api<CurrentUser>("/auth/me"),
          api<{ staffCompanyCode: number }>("/organizations/" + organizationId),
        ],
      );
      const membership = me.memberships.find(
        (item) => item.organizationId === organizationId,
      );
      setStaffCompanyCode(company.staffCompanyCode);
      setMembers(memberRows);
      setRoles(roleRows);
      setBranches(branchRows);
      setPermissions(membership?.permissions ?? []);
      const staffId = new URLSearchParams(window.location.search).get("staff");
      if (
        staffId &&
        /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(staffId) &&
        membership?.permissions.includes("user.invite") &&
        membership.permissions.includes("role.assign")
      ) {
        const profile = await api<Staff>(
          `/organizations/${organizationId}/staff/${staffId}`,
        );
        if (profile.isActive && !profile.user && profile.email)
          setInviteProfile(profile);
        else
          setMessage(
            "Choose an active, unlinked staff profile with an email address.",
          );
      }
    } catch (caught) {
      setMessage(
        caught instanceof Error ? caught.message : "Unable to load users.",
      );
    }
  }
  async function invite(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!organizationId) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    try {
      const result = await api<InvitationResult>(
        `/organizations/${organizationId}/users`,
        {
          method: "POST",
          body: JSON.stringify({
            name: data.get("name"),
            email: data.get("email"),
            roleId: data.get("roleId"),
            branchId: data.get("branchId") || null,
            staffProfileId: inviteProfile?.id,
          }),
        },
      );
      form.reset();
      if (inviteProfile) {
        setInviteProfile(undefined);
        window.history.replaceState(null, "", "/settings/users");
      }
      setMessage(
        result.emailDelivery === "SENT"
          ? `Invitation emailed. Employee ID ${result.employeeNumber ?? "generated"}. The team member will create a private password from the secure link.`
          : result.emailDelivery === "FAILED"
            ? "User created, but email delivery failed. Check the SMTP settings before inviting more users."
            : result.invitationToken
              ? `Invitation created. Development token: ${result.invitationToken}`
              : result.emailDelivery === "EXISTING_ACCOUNT"
                ? "Existing AllShops user added. They can sign in with their current password."
                : "User added, but invitation email is not configured.",
      );
      await load();
    } catch (caught) {
      setMessage(
        caught instanceof Error ? caught.message : "Unable to add user.",
      );
    }
  }
  async function update(event: FormEvent<HTMLFormElement>, member: Member) {
    event.preventDefault();
    if (!organizationId) return;
    const data = new FormData(event.currentTarget);
    try {
      const updated = await api<Member>(
        `/organizations/${organizationId}/users/${member.id}`,
        {
          method: "PATCH",
          body: JSON.stringify({
            roleId: data.get("roleId"),
            branchId: data.get("branchId") || null,
            status: data.get("status"),
          }),
        },
      );
      setMembers((rows) =>
        rows.map((row) => (row.id === updated.id ? updated : row)),
      );
      setMessage("Membership updated.");
    } catch (caught) {
      setMessage(
        caught instanceof Error ? caught.message : "Unable to update user.",
      );
    }
  }
  async function resend(member: Member) {
    if (!organizationId) return;
    try {
      const result = await api<InvitationResult>(
        `/organizations/${organizationId}/users/${member.id}/resend-invitation`,
        { method: "POST" },
      );
      setMessage(
        result.emailDelivery === "SENT"
          ? `A fresh activation link was emailed to ${member.user.email}.`
          : "A fresh invitation was created, but email delivery failed. Check SMTP settings.",
      );
    } catch (caught) {
      setMessage(
        caught instanceof Error
          ? caught.message
          : "Unable to resend invitation.",
      );
    }
  }
  async function sendPasswordReset(member: Member) {
    if (!organizationId) return;
    try {
      const result = await api<{
        emailDelivery: "SENT" | "FAILED" | "NOT_CONFIGURED";
      }>(
        `/organizations/${organizationId}/users/${member.id}/send-password-reset`,
        { method: "POST" },
      );
      setMessage(
        result.emailDelivery === "SENT"
          ? `A password-reset link was emailed to ${member.user.email}.`
          : "The reset was created, but email delivery failed. Check SMTP settings.",
      );
    } catch (caught) {
      setMessage(
        caught instanceof Error
          ? caught.message
          : "Unable to send password reset.",
      );
    }
  }
  const canInvite =
    permissions.includes("user.invite") && permissions.includes("role.assign");
  const canUpdate =
    permissions.includes("user.update") && permissions.includes("role.assign");
  return (
    <AppShell title="Users">
      <section className="card">
        <span className="eyebrow">Least-privilege access</span>
        <h2>Role allocation</h2>
        {staffCompanyCode && <p>Company sign-in code <strong>{staffCompanyCode}</strong></p>}
        {organizationId && (
          <div className="auth-assist">
            <Link href={`/staff-sign-in?organization=${encodeURIComponent(organizationId)}`}>
              Open staff sign-in
            </Link>
            <button
              className="secondary"
              type="button"
              onClick={async () => {
                const url = new URL("/staff-sign-in", window.location.origin);
                url.searchParams.set("organization", organizationId);
                try {
                  await navigator.clipboard.writeText(url.href);
                  setStaffLinkCopied(true);
                } catch {
                  setMessage("Open staff sign-in and copy its address to share it.");
                }
              }}
            >
              {staffLinkCopied ? "Link copied" : "Copy staff sign-in link"}
            </button>
          </div>
        )}
        <p className="muted">
          Assign the narrowest role needed. Branch roles cannot be saved without
          a branch, and nobody can grant permissions they do not hold.
        </p>
        <div className="context-grid">
          {roles.map((role) => (
            <div key={role.id}>
              <strong>{role.name}</strong>
              <small>
                {roleGuidance[role.code] ?? "Custom organization role"}
              </small>
              <small>
                {role.permissions.length} permissions
                {branchRoles.has(role.code) ? " · branch required" : ""}
              </small>
            </div>
          ))}
        </div>
        <div className="table-list">
          {members.map((member) => (
            <form
              className="table-row member-row"
              key={member.id}
              onSubmit={(event) => update(event, member)}
            >
              <div>
                <strong>{member.user.name}</strong>
                <small>
                  {member.employeeNumber} · {member.user.email}
                </small>
              </div>
              <select
                name="roleId"
                defaultValue={member.role.id}
                disabled={!canUpdate}
              >
                {roles.map((role) => (
                  <option key={role.id} value={role.id}>
                    {role.name}
                    {branchRoles.has(role.code) ? " · branch" : ""}
                    {organizationRoles.has(role.code) ? " · all branches" : ""}
                  </option>
                ))}
              </select>
              <select
                name="branchId"
                defaultValue={member.branchId ?? ""}
                disabled={!canUpdate}
              >
                <option value="">All branches</option>
                {branches.map((branch) => (
                  <option key={branch.id} value={branch.id}>
                    {branch.name}
                  </option>
                ))}
              </select>
              <select
                name="status"
                defaultValue={
                  member.status === "INVITED" ? "ACTIVE" : member.status
                }
                disabled={!canUpdate}
              >
                <option value="ACTIVE">Active</option>
                <option value="SUSPENDED">Inactive</option>
              </select>
              <div className="member-actions">
                {canUpdate && <button className="secondary">Save</button>}
                {member.status === "INVITED" && canInvite && (
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => void resend(member)}
                  >
                    Resend invite
                  </button>
                )}
                {member.status === "ACTIVE" && canUpdate && (
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => void sendPasswordReset(member)}
                  >
                    Send password reset
                  </button>
                )}
              </div>
            </form>
          ))}
        </div>
        {canInvite && (
          <form
            className="form compact"
            key={inviteProfile?.id ?? "new"}
            onSubmit={invite}
          >
            <h2>Add user</h2>
            {inviteProfile && (
              <p>
                Linking employee <strong>{inviteProfile.employeeNumber}</strong>{" "}
                to this login.
              </p>
            )}
            <p className="muted">
              New users receive a branded activation link, their employee ID and
              a temporary password. After activation, their first sign-in
              requires them to choose a new private password; administrators
              never see or store that private password.
            </p>
            <div className="form-grid">
              <label>
                Name
                <input
                  name="name"
                  required
                  minLength={2}
                  defaultValue={inviteProfile?.displayName}
                />
              </label>
              <label>
                Email
                <input
                  name="email"
                  type="email"
                  required
                  defaultValue={inviteProfile?.email ?? ""}
                  readOnly={Boolean(inviteProfile)}
                />
              </label>
              <label>
                Role
                <select name="roleId" required>
                  {roles.map((role) => (
                    <option key={role.id} value={role.id}>
                      {role.name}
                      {branchRoles.has(role.code) ? " · branch" : ""}
                      {organizationRoles.has(role.code)
                        ? " · all branches"
                        : ""}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Branch
                <select name="branchId">
                  <option value="">All branches</option>
                  {branches.map((branch) => (
                    <option key={branch.id} value={branch.id}>
                      {branch.name}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <button>Add user</button>
          </form>
        )}
        {message && <p className="notice">{message}</p>}
      </section>
    </AppShell>
  );
}
