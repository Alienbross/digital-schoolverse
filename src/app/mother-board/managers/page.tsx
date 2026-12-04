"use client";

import { useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import type { School } from "@/lib/types";
import {
  createManagerAccount,
  fetchManagers,
  managerSchoolNames,
  removeManager,
  setManagerSchools,
  type ManagerRow,
} from "@/lib/managers";
import PasswordInput from "@/components/password-input";
import { btnCls, Card, inputCls, labelCls } from "@/components/ui";

/** Mother Board > Managers - platform owner only. Create manager
 *  accounts that work directly under the owner and manage the
 *  schools they are assigned - one, several or all. A manager never
 *  gets owner powers: no creating schools, no plan changes, no
 *  deleting schools, no avatar/colour/web-address changes. */
export default function MotherBoardManagers() {
  const [managers, setManagers] = useState<ManagerRow[]>([]);
  const [schools, setSchools] = useState<School[]>([]);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const [allSchools, setAllSchools] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  // Editing one manager's schools: manager id -> picked ids + all flag.
  const [editId, setEditId] = useState("");
  const [editPicked, setEditPicked] = useState<string[]>([]);
  const [editAll, setEditAll] = useState(false);

  const load = async () => {
    setManagers(await fetchManagers());
    const { data } = await supabase.from("schools").select("*").order("name");
    setSchools((data as School[]) ?? []);
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !email.trim()) return;
    if (password.trim().length < 8) {
      setMsg("The manager password needs at least 8 characters.");
      return;
    }
    if (!allSchools && picked.length === 0) {
      setMsg("Pick at least one school for this manager - or tick All schools.");
      return;
    }
    setBusy(true);
    setMsg("");
    const res = await createManagerAccount({
      name: name.trim(),
      email: email.trim(),
      password: password.trim(),
      schoolIds: picked,
      allSchools,
    });
    if (!res.ok) {
      setMsg(`Could not create manager: ${res.error}`);
      setBusy(false);
      return;
    }
    setMsg(
      `Manager ${name.trim()} created - they sign in at /login with ${email.trim().toLowerCase()} and the password you set. Share the password with them yourself.`,
    );
    setName("");
    setEmail("");
    setPassword("");
    setPicked([]);
    setAllSchools(false);
    setBusy(false);
    load();
  };

  const startEdit = (row: ManagerRow) => {
    setEditId(row.profile.id);
    setEditPicked(row.schools.map((a) => a.school_id).filter((id): id is string => Boolean(id)));
    setEditAll(row.allSchools);
  };

  const saveEdit = async (row: ManagerRow) => {
    if (!editAll && editPicked.length === 0) {
      setMsg("Pick at least one school - or tick All schools.");
      return;
    }
    const res = await setManagerSchools({
      managerId: row.profile.id,
      schoolIds: editPicked,
      allSchools: editAll,
    });
    setMsg(
      res.ok
        ? `Schools updated for ${row.profile.display_name ?? row.profile.email}.`
        : `Could not update: ${res.error}`,
    );
    setEditId("");
    load();
  };

  const resetPassword = async (row: ManagerRow) => {
    const { error } = await supabase.auth.resetPasswordForEmail(row.profile.email, {
      redirectTo: `${window.location.origin}/reset-password`,
    });
    setMsg(
      error
        ? `Could not send reset: ${error.message}`
        : `Password-reset email sent to ${row.profile.email}.`,
    );
  };

  const remove = async (row: ManagerRow) => {
    if (
      !window.confirm(
        `Remove the manager ${row.profile.display_name ?? row.profile.email}? They lose access to their schools at once.`,
      )
    )
      return;
    const res = await removeManager(row.profile.id);
    setMsg(
      res.ok
        ? `Manager ${row.profile.display_name ?? row.profile.email} removed.`
        : `Could not remove: ${res.error}`,
    );
    load();
  };

  return (
    <div>
      {msg && <p className="mb-4 text-sm font-medium text-royal">{msg}</p>}
      <div className="grid gap-4 md:grid-cols-3">
        <Card>
          <h2 className="mb-3 font-semibold">Create a manager</h2>
          <form onSubmit={create} className="space-y-3">
            <div>
              <label className={labelCls}>Name</label>
              <input
                className={inputCls}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Adaeze Okafor"
              />
            </div>
            <div>
              <label className={labelCls}>Email</label>
              <input
                className={inputCls}
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="manager@example.com"
              />
            </div>
            <div>
              <label className={labelCls}>Password (their first password)</label>
              <PasswordInput
                value={password}
                onChange={setPassword}
                autoComplete="new-password"
                placeholder="At least 8 characters"
              />
              <p className="mt-1 text-xs text-slate-400">
                Set this and the manager signs in straight away with this
                email and password - send them both yourself, no email is
                sent.
              </p>
            </div>
            <div>
              <label className={labelCls}>Schools they manage</label>
              <label className="mb-2 flex items-center gap-2 text-sm font-semibold">
                <input
                  type="checkbox"
                  checked={allSchools}
                  onChange={(e) => {
                    setAllSchools(e.target.checked);
                    if (e.target.checked) setPicked([]);
                  }}
                />
                All schools (including ones created later)
              </label>
              {!allSchools && (
                <div className="space-y-1">
                  {schools.map((s) => (
                    <label key={s.id} className="flex items-center gap-2 text-sm">
                      <input
                        type="checkbox"
                        checked={picked.includes(s.id)}
                        onChange={(e) =>
                          setPicked((prev) =>
                            e.target.checked
                              ? [...prev, s.id]
                              : prev.filter((id) => id !== s.id),
                          )
                        }
                      />
                      {s.name} <span className="text-xs text-slate-400">· {s.plan}</span>
                    </label>
                  ))}
                  {schools.length === 0 && (
                    <p className="text-sm text-slate-400">No schools yet.</p>
                  )}
                </div>
              )}
            </div>
            <button className={btnCls} disabled={busy}>
              Create manager
            </button>
          </form>
          <p className="mt-3 text-xs text-slate-400">
            A manager sees only their assigned schools, and can generate
            logins and reset passwords for them. They cannot create,
            suspend or delete schools, change a plan, or change a
            school&apos;s avatar, colour or web address - that stays
            with you.
          </p>
        </Card>

        <div className="md:col-span-2">
          <Card>
            <h2 className="mb-3 font-semibold">Managers ({managers.length})</h2>
            <ul className="space-y-3 text-sm">
              {managers.map((row) => (
                <li key={row.profile.id} className="rounded-lg bg-mist px-3 py-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span>
                      <strong>{row.profile.display_name ?? row.profile.email}</strong>
                      <span className="block text-xs text-slate-500">
                        {row.profile.email} · {managerSchoolNames(row, schools)}
                      </span>
                    </span>
                    <span className="flex flex-wrap gap-2 text-xs font-semibold">
                      <button className="text-royal" onClick={() => startEdit(row)}>
                        Edit schools
                      </button>
                      <button className="text-royal" onClick={() => resetPassword(row)}>
                        Reset password
                      </button>
                      <button className="text-red-600" onClick={() => remove(row)}>
                        Remove
                      </button>
                    </span>
                  </div>
                  {editId === row.profile.id && (
                    <div className="mt-3 space-y-2 border-t border-line pt-3">
                      <label className="flex items-center gap-2 text-sm font-semibold">
                        <input
                          type="checkbox"
                          checked={editAll}
                          onChange={(e) => {
                            setEditAll(e.target.checked);
                            if (e.target.checked) setEditPicked([]);
                          }}
                        />
                        All schools (including ones created later)
                      </label>
                      {!editAll && (
                        <div className="space-y-1">
                          {schools.map((s) => (
                            <label key={s.id} className="flex items-center gap-2 text-sm">
                              <input
                                type="checkbox"
                                checked={editPicked.includes(s.id)}
                                onChange={(e) =>
                                  setEditPicked((prev) =>
                                    e.target.checked
                                      ? [...prev, s.id]
                                      : prev.filter((id) => id !== s.id),
                                  )
                                }
                              />
                              {s.name}
                            </label>
                          ))}
                        </div>
                      )}
                      <div className="flex gap-2">
                        <button className={btnCls} onClick={() => saveEdit(row)}>
                          Save schools
                        </button>
                        <button
                          className="rounded-lg border border-line px-4 py-2 text-sm font-semibold"
                          onClick={() => setEditId("")}
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  )}
                </li>
              ))}
              {managers.length === 0 && (
                <li className="text-slate-400">No managers yet.</li>
              )}
            </ul>
          </Card>
        </div>
      </div>
    </div>
  );
}
