"use client";
import { useParams } from "next/navigation";
import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import { AppShell } from "../../components/app-shell";
import { usePermissions } from "../../components/permission-context";
import { api, selectedOrganization } from "../../lib/api";
import type {
  Branch,
  Paged as CataloguePaged,
  Product,
} from "../../lib/catalogue";
import type { Availability, Staff } from "../../lib/phase5";

const days = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];
export default function StaffDetailPage() {
  return (
    <AppShell title="Staff profile">
      <StaffDetails />
    </AppShell>
  );
}

function StaffDetails() {
  const { can } = usePermissions();
  const canReadCatalogue = can("catalogue.read");
  const { id } = useParams<{ id: string }>();
  const organizationId = selectedOrganization();
  const [staff, setStaff] = useState<Staff | null>(null);
  const [services, setServices] = useState<Product[]>([]);
  const [branches, setBranches] = useState<Branch[]>([]);
  const [ranges, setRanges] = useState<Availability[]>([]);
  const [message, setMessage] = useState("");
  async function load() {
    if (!organizationId) return;
    try {
      const [profile, products, branchRows, availability] = await Promise.all([
        api<Staff>(`/organizations/${organizationId}/staff/${id}`),
        canReadCatalogue
          ? api<CataloguePaged<Product>>(
              `/organizations/${organizationId}/products?pageSize=100&type=SERVICE`,
            )
          : null,
        api<Branch[]>(`/organizations/${organizationId}/branches`),
        api<Availability[]>(
          `/organizations/${organizationId}/staff/${id}/availability`,
        ),
      ]);
      setStaff(profile);
      setServices(products?.items ?? []);
      setBranches(branchRows);
      setRanges(availability);
    } catch (error) {
      setMessage(
        error instanceof Error ? error.message : "Unable to load staff.",
      );
    }
  }
  useEffect(() => {
    void load();
  }, [organizationId, id, canReadCatalogue]);
  async function addService(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!organizationId) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    await api(`/organizations/${organizationId}/staff/${id}/services`, {
      method: "POST",
      body: JSON.stringify({ serviceProductId: data.get("serviceProductId") }),
    });
    form.reset();
    setMessage("Service capability saved.");
    await load();
  }
  async function addBranch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!organizationId) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    await api(`/organizations/${organizationId}/staff/${id}/branches`, {
      method: "POST",
      body: JSON.stringify({ branchId: data.get("branchId"), isPrimary: true }),
    });
    form.reset();
    setMessage("Branch assignment saved.");
    await load();
  }
  async function saveAvailability(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!organizationId) return;
    const data = new FormData(event.currentTarget);
    const next = {
      branchId: String(data.get("branchId")),
      dayOfWeek: Number(data.get("dayOfWeek")),
      startTime: String(data.get("startTime")),
      endTime: String(data.get("endTime")),
      isActive: true,
    };
    await api(`/organizations/${organizationId}/staff/${id}/availability`, {
      method: "PUT",
      body: JSON.stringify({
        ranges: [
          ...ranges.map(
            ({ branchId, dayOfWeek, startTime, endTime, isActive }) => ({
              branchId,
              dayOfWeek,
              startTime,
              endTime,
              isActive,
            }),
          ),
          next,
        ],
      }),
    });
    setMessage("Availability saved.");
    await load();
  }
  async function saveProfile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!organizationId) return;
    const data = new FormData(event.currentTarget);
    try {
      const profile = await api<Staff>(
        `/organizations/${organizationId}/staff/${id}`,
        {
          method: "PATCH",
          body: JSON.stringify({
            displayName: data.get("displayName"),
            email: data.get("email") || null,
            jobTitle: data.get("jobTitle") || null,
            isActive: data.get("status") === "active",
          }),
        },
      );
      setStaff((current) => (current ? { ...current, ...profile } : profile));
      setMessage("Staff record saved.");
    } catch (error) {
      setMessage(
        error instanceof Error ? error.message : "Unable to save staff record.",
      );
    }
  }
  return (
    <>
      {message && <p className="notice">{message}</p>}
      <div className="two-column">
        <section className="card">
          <h2>{staff?.displayName ?? "Profile"}</h2>
          {staff?.employeeNumber && (
            <p>
              Employee number <strong>{staff.employeeNumber}</strong>
            </p>
          )}
          {staff?.legacyEmployeeNumber &&
            staff.legacyEmployeeNumber !== staff.employeeNumber && (
              <p>Previous employee reference {staff.legacyEmployeeNumber}</p>
            )}
          <p>{staff?.jobTitle ?? "No job title"}</p>
          <p>{staff?.phone ?? staff?.email ?? "No contact details"}</p>
          <p>{staff?.isBookable ? "Available for booking" : "Not bookable"}</p>
          {staff?.isActive &&
            !staff.user &&
            staff.email &&
            can("user.invite", "role.assign", "user.read") && (
              <Link href={`/settings/users?staff=${staff.id}`}>
                Invite to sign in
              </Link>
            )}
          {staff && can("staff.update") && (
            <form className="form" key={staff.id} onSubmit={saveProfile}>
              <label>
                Name
                <input
                  name="displayName"
                  defaultValue={staff.displayName}
                  required
                />
              </label>
              <label>
                Work email
                <input
                  name="email"
                  type="email"
                  defaultValue={staff.email ?? ""}
                />
              </label>
              <label>
                Job title
                <input name="jobTitle" defaultValue={staff.jobTitle ?? ""} />
              </label>
              <label>
                Employment status
                <select
                  name="status"
                  defaultValue={staff.isActive ? "active" : "inactive"}
                >
                  <option value="active">Active</option>
                  <option value="inactive">Inactive</option>
                </select>
              </label>
              {staff.user && (
                <small>
                  Manage sign-in access separately in Settings → Users.
                </small>
              )}
              <button>Save staff record</button>
            </form>
          )}
          <h2>Service capabilities</h2>
          <ul>
            {staff?.services?.map((row) => (
              <li key={row.id}>
                {row.serviceProduct?.name ?? row.serviceProductId}
              </li>
            ))}
          </ul>
          {canReadCatalogue && can("staff.update") && (
            <form onSubmit={addService}>
              <select required name="serviceProductId">
                <option value="">Select service</option>
                {services.map((row) => (
                  <option value={row.id} key={row.id}>
                    {row.name}
                  </option>
                ))}
              </select>
              <button>Add service</button>
            </form>
          )}
        </section>
        <section className="card">
          <h2>Branches</h2>
          <ul>
            {staff?.branches?.map((row) => (
              <li key={row.id}>{row.branch?.name ?? row.branchId}</li>
            ))}
          </ul>
          <form onSubmit={addBranch}>
            <select required name="branchId">
              <option value="">Select branch</option>
              {branches.map((row) => (
                <option value={row.id} key={row.id}>
                  {row.name}
                </option>
              ))}
            </select>
            <button>Assign</button>
          </form>
          <h2>Weekly availability</h2>
          <ul>
            {ranges.map((row) => (
              <li key={row.id}>
                {days[row.dayOfWeek]} {row.startTime}–{row.endTime}
              </li>
            ))}
          </ul>
          <form className="stack" onSubmit={saveAvailability}>
            <select required name="branchId">
              <option value="">Branch</option>
              {branches.map((row) => (
                <option value={row.id} key={row.id}>
                  {row.name}
                </option>
              ))}
            </select>
            <select name="dayOfWeek">
              {days.map((day, index) => (
                <option value={index} key={day}>
                  {day}
                </option>
              ))}
            </select>
            <input required name="startTime" type="time" defaultValue="09:00" />
            <input required name="endTime" type="time" defaultValue="17:00" />
            <button>Add hours</button>
          </form>
        </section>
      </div>
    </>
  );
}
