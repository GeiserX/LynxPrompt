"use client";

import { useState, useEffect } from "react";
import { useSession } from "next-auth/react";
import { useRouter, useParams } from "next/navigation";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Footer } from "@/components/footer";
import { PageHeader } from "@/components/page-header";
import {
  Users,
  Settings,
  Mail,
  Crown,
  UserPlus,
  Trash2,
  Loader2,
  Building2,
  Copy,
  Check,
  Camera,
  LogOut,
  ShieldCheck,
  ShieldOff,
  X,
} from "lucide-react";
import { SSOConfigPanel } from "@/components/sso-config";

interface TeamMember {
  id: string;
  userId: string;
  role: "ADMIN" | "MEMBER";
  joinedAt: string;
  lastActiveAt: string | null;
  user: {
    id: string;
    email: string;
    name: string | null;
    displayName: string | null;
  };
}

interface TeamInvitation {
  id: string;
  email: string;
  role: "ADMIN" | "MEMBER";
  status: "PENDING" | "ACCEPTED" | "REVOKED" | "EXPIRED";
  token: string;
  expiresAt: string;
  createdAt: string;
}

interface Team {
  id: string;
  name: string;
  slug: string;
  logo: string | null;
  maxSeats: number;
  createdAt: string;
  members: TeamMember[];
  invitations: TeamInvitation[];
  _count: {
    members: number;
  };
}

export default function TeamManagementPage() {
  const { data: session, status } = useSession();
  const router = useRouter();
  const params = useParams();
  const slug = params.slug as string;

  const [team, setTeam] = useState<Team | null>(null);
  const [invitationTime, setInvitationTime] = useState(Date.now);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [userRole, setUserRole] = useState<"ADMIN" | "MEMBER" | null>(null);

  // Invite form state
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteRole, setInviteRole] = useState<"ADMIN" | "MEMBER">("MEMBER");
  const [inviting, setInviting] = useState(false);
  const [inviteError, setInviteError] = useState<string | null>(null);
  const [inviteSuccess, setInviteSuccess] = useState<string | null>(null);
  const [copiedLink, setCopiedLink] = useState<string | null>(null);
  const [seatsInput, setSeatsInput] = useState("");
  const [savingSeats, setSavingSeats] = useState(false);
  const [seatsError, setSeatsError] = useState<string | null>(null);
  
  // Logo upload state
  const [uploadingLogo, setUploadingLogo] = useState(false);
  const [logoError, setLogoError] = useState<string | null>(null);

  useEffect(() => {
    if (status === "unauthenticated") {
      router.push("/auth/signin");
      return;
    }

    if (status === "authenticated" && slug) {
      fetchTeam();
    }
  }, [status, slug]);

  async function fetchTeam() {
    try {
      // First get billing status to find team ID
      const billingRes = await fetch("/api/billing/status");
      const billingData = await billingRes.json();

      const teams = billingData.teams || (billingData.team ? [billingData.team] : []);
      if (!billingData.isTeamsUser || teams.length === 0) {
        setError("You are not part of any team");
        setLoading(false);
        return;
      }

      const matchedTeam = teams.find((t: { slug: string }) => t.slug === slug);
      if (!matchedTeam) {
        setError("Team not found");
        setLoading(false);
        return;
      }

      const teamId = matchedTeam.id;
      setUserRole(matchedTeam.role);

      // Fetch full team details
      const teamRes = await fetch(`/api/teams/${teamId}`);
      if (!teamRes.ok) {
        throw new Error("Failed to fetch team");
      }
      const teamData = await teamRes.json();
      setTeam(teamData.team);
      setSeatsInput(String(teamData.team?.maxSeats ?? ""));

      // Fetch members
      const membersRes = await fetch(`/api/teams/${teamId}/members`);
      if (membersRes.ok) {
        const membersData = await membersRes.json();
        setTeam(prev => prev ? { ...prev, members: membersData.members } : null);
      }

      // Fetch invitations (admin only)
      if (matchedTeam.role === "ADMIN") {
        const invitesRes = await fetch(`/api/teams/${teamId}/invitations`);
        if (invitesRes.ok) {
          const invitesData = await invitesRes.json();
          setInvitationTime(Date.now());
          setTeam(prev => prev ? { ...prev, invitations: invitesData.invitations } : null);
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load team");
    } finally {
      setLoading(false);
    }
  }

  const handleInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!team || !inviteEmail.trim()) return;

    setInviting(true);
    setInviteError(null);
    setInviteSuccess(null);

    try {
      const res = await fetch(`/api/teams/${team.id}/invitations`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: inviteEmail, role: inviteRole }),
      });

      const data = await res.json();

      if (!res.ok) {
        if (data.code === "SEATS_REQUIRED") {
          throw new Error("All seats are in use. Raise the seat count under Team Info, then invite again.");
        }
        throw new Error(data.error || "Failed to send invitation");
      }

      const result = data.results?.[0]?.status;
      const created = data.invitationLinks?.[0];
      if (result === "already_member") {
        setInviteSuccess(`${inviteEmail} is already a member`);
      } else if (result === "already_invited") {
        setInviteSuccess(`${inviteEmail} already has a pending invitation. Use Copy Link below.`);
      } else if (created?.emailed) {
        setInviteSuccess(`Invitation emailed to ${inviteEmail}`);
      } else {
        setInviteSuccess(
          `Invitation created for ${inviteEmail}, but no email was sent. Use Copy Link below and send it yourself.`
        );
      }
      setInviteEmail("");
      fetchTeam();
    } catch (err) {
      setInviteError(err instanceof Error ? err.message : "Failed to send invitation");
    } finally {
      setInviting(false);
    }
  };

  const handleCopyInviteLink = async (token: string) => {
    const link = `${window.location.origin}/teams/join?token=${token}`;
    await navigator.clipboard.writeText(link);
    setCopiedLink(token);
    setTimeout(() => setCopiedLink(null), 2000);
  };

  const handleRevokeInvite = async (invitationId: string, email: string) => {
    if (!team || !confirm(`Revoke the invitation for ${email}?`)) return;

    try {
      const res = await fetch(`/api/teams/${team.id}/invitations?invitationId=${invitationId}`, {
        method: "DELETE",
      });
      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error || "Failed to revoke invitation");
      }
      fetchTeam();
    } catch (err) {
      alert(err instanceof Error ? err.message : "Failed to revoke invitation");
    }
  };

  const handleChangeRole = async (memberId: string, role: "ADMIN" | "MEMBER") => {
    if (!team) return;

    try {
      const res = await fetch(`/api/teams/${team.id}/members`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ memberId, role }),
      });
      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error || "Failed to change role");
      }
      fetchTeam();
    } catch (err) {
      alert(err instanceof Error ? err.message : "Failed to change role");
    }
  };

  const handleLeaveTeam = async (memberId: string) => {
    if (!team || !confirm(`Leave ${team.name}?`)) return;

    try {
      const res = await fetch(`/api/teams/${team.id}/members?memberId=${memberId}`, {
        method: "DELETE",
      });
      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error || "Failed to leave team");
      }
      router.push("/dashboard");
    } catch (err) {
      alert(err instanceof Error ? err.message : "Failed to leave team");
    }
  };

  const handleDeleteTeam = async () => {
    if (!team) return;
    const typed = prompt(
      `This deletes ${team.name}, its members list and its invitations. Type the team slug (${team.slug}) to confirm.`
    );
    if (typed !== team.slug) return;

    try {
      const res = await fetch(`/api/teams/${team.id}`, { method: "DELETE" });
      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error || "Failed to delete team");
      }
      router.push("/dashboard");
    } catch (err) {
      alert(err instanceof Error ? err.message : "Failed to delete team");
    }
  };

  const handleSaveSeats = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!team) return;
    const maxSeats = parseInt(seatsInput, 10);
    if (!Number.isInteger(maxSeats) || maxSeats < 3) {
      setSeatsError("A team needs at least 3 seats");
      return;
    }

    setSavingSeats(true);
    setSeatsError(null);
    try {
      const res = await fetch(`/api/teams/${team.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ maxSeats }),
      });
      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error || "Failed to update seats");
      }
      fetchTeam();
    } catch (err) {
      setSeatsError(err instanceof Error ? err.message : "Failed to update seats");
    } finally {
      setSavingSeats(false);
    }
  };

  const handleRemoveMember = async (memberId: string) => {
    if (!team || !confirm("Are you sure you want to remove this member?")) return;

    try {
      const res = await fetch(`/api/teams/${team.id}/members?memberId=${memberId}`, {
        method: "DELETE",
      });

      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error || "Failed to remove member");
      }

      fetchTeam();
    } catch (err) {
      alert(err instanceof Error ? err.message : "Failed to remove member");
    }
  };

  const handleLogoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!team || !e.target.files?.[0]) return;
    
    const file = e.target.files[0];
    setLogoError(null);
    setUploadingLogo(true);

    try {
      const formData = new FormData();
      formData.append("file", file);

      const res = await fetch(`/api/teams/${team.id}/logo`, {
        method: "POST",
        body: formData,
      });

      const data = await res.json();

      if (!res.ok) {
        throw new Error(data.error || "Failed to upload logo");
      }

      // Refresh team data to get new logo URL
      fetchTeam();
    } catch (err) {
      setLogoError(err instanceof Error ? err.message : "Failed to upload logo");
    } finally {
      setUploadingLogo(false);
    }
  };

  const handleLogoRemove = async () => {
    if (!team || !confirm("Remove team logo?")) return;

    try {
      const res = await fetch(`/api/teams/${team.id}/logo`, {
        method: "DELETE",
      });

      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error || "Failed to remove logo");
      }

      fetchTeam();
    } catch (err) {
      setLogoError(err instanceof Error ? err.message : "Failed to remove logo");
    }
  };

  const pendingInvitations = (team?.invitations || []).filter(
    (i) => i.status === "PENDING" && new Date(i.expiresAt).getTime() > invitationTime
  );

  // Refresh the list when the next pending invitation expires.
  const nextExpiry = Math.min(...pendingInvitations.map((i) => Date.parse(i.expiresAt)));
  useEffect(() => {
    if (!Number.isFinite(nextExpiry)) return;
    const delay = Math.min(Math.max(0, nextExpiry - Date.now()), 2_147_483_647);
    const timer = setTimeout(() => setInvitationTime(Date.now()), delay);
    return () => clearTimeout(timer);
  }, [nextExpiry, invitationTime]);

  if (status === "loading" || loading) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex min-h-screen flex-col">
        <PageHeader currentPage={`teams/${slug}`} breadcrumbLabel="Team" />
        <main className="flex flex-1 flex-col items-center justify-center gap-4 p-8">
          <p className="text-lg text-muted-foreground">{error}</p>
          <Button asChild>
            <Link href="/dashboard">Go to Dashboard</Link>
          </Button>
        </main>
        <Footer />
      </div>
    );
  }

  return (
    <div className="flex min-h-screen flex-col bg-gradient-to-b from-background to-muted/20">
      <PageHeader currentPage={`teams/${slug}`} breadcrumbLabel={team?.name || "Team"} />

      <main className="flex-1 py-8">
        <div className="container mx-auto max-w-5xl px-4">

          {/* Team Header */}
          <div className="mb-8 flex items-start justify-between">
            <div className="flex items-center gap-4">
              {/* Team Logo */}
              <div className="relative group">
                {team?.logo ? (
                  <img
                    src={team.logo}
                    alt={team.name}
                    className="h-16 w-16 rounded-xl object-contain bg-muted"
                    style={{ maxWidth: "64px", maxHeight: "64px" }}
                  />
                ) : (
                  <div className="flex h-16 w-16 items-center justify-center rounded-xl bg-gradient-to-br from-teal-500 to-cyan-500 text-white">
                    <Building2 className="h-8 w-8" />
                  </div>
                )}
                {userRole === "ADMIN" && (
                  <label className="absolute inset-0 flex cursor-pointer items-center justify-center rounded-xl bg-black/50 opacity-0 transition-opacity group-hover:opacity-100">
                    <input
                      type="file"
                      accept="image/*"
                      onChange={handleLogoUpload}
                      className="hidden"
                      disabled={uploadingLogo}
                    />
                    {uploadingLogo ? (
                      <Loader2 className="h-6 w-6 animate-spin text-white" />
                    ) : (
                      <Camera className="h-6 w-6 text-white" />
                    )}
                  </label>
                )}
              </div>
              <div>
                <h1 className="text-2xl font-bold">{team?.name}</h1>
                <p className="text-muted-foreground">
                  {team?._count?.members || team?.members?.length || 0} members
                </p>
                {logoError && (
                  <p className="text-sm text-red-500">{logoError}</p>
                )}
              </div>
            </div>
            {userRole === "ADMIN" && (
              <span className="inline-flex items-center gap-1 rounded-full bg-teal-100 px-3 py-1 text-sm font-medium text-teal-800 dark:bg-teal-900/30 dark:text-teal-300">
                <Crown className="h-4 w-4" />
                Admin
              </span>
            )}
          </div>

          <div className="grid gap-6 lg:grid-cols-3">
            {/* Members Section */}
            <div className="lg:col-span-2 space-y-6">
              {/* Team Members */}
              <div className="rounded-xl border bg-card p-6">
                <div className="mb-4 flex items-center justify-between">
                  <h2 className="flex items-center gap-2 text-lg font-semibold">
                    <Users className="h-5 w-5 text-teal-500" />
                    Team Members
                  </h2>
                </div>

                <div className="space-y-3">
                  {team?.members?.map((member) => (
                    <div
                      key={member.id}
                      className="flex items-center justify-between rounded-lg border p-3"
                    >
                      <div className="flex items-center gap-3">
                        <div className="flex h-10 w-10 items-center justify-center rounded-full bg-muted text-sm font-medium">
                          {(member.user.displayName || member.user.name || member.user.email)?.[0]?.toUpperCase()}
                        </div>
                        <div>
                          <p className="font-medium">
                            {member.user.displayName || member.user.name || member.user.email}
                          </p>
                          <p className="text-sm text-muted-foreground">{member.user.email}</p>
                          {member.lastActiveAt && (
                            <p className="text-xs text-muted-foreground">
                              Last seen {new Date(member.lastActiveAt).toLocaleDateString()}
                            </p>
                          )}
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        {member.role === "ADMIN" && (
                          <span className="rounded-full bg-teal-100 px-2 py-0.5 text-xs font-medium text-teal-800 dark:bg-teal-900/30 dark:text-teal-300">
                            Admin
                          </span>
                        )}
                        {userRole === "ADMIN" && member.user.id !== session?.user?.id && (
                          <button
                            onClick={() =>
                              handleChangeRole(member.id, member.role === "ADMIN" ? "MEMBER" : "ADMIN")
                            }
                            className="rounded p-1 text-muted-foreground hover:bg-muted"
                            title={member.role === "ADMIN" ? "Make member" : "Make admin"}
                            aria-label={member.role === "ADMIN" ? "Make member" : "Make admin"}
                          >
                            {member.role === "ADMIN" ? (
                              <ShieldOff className="h-4 w-4" />
                            ) : (
                              <ShieldCheck className="h-4 w-4" />
                            )}
                          </button>
                        )}
                        {member.user.id === session?.user?.id && (
                          <button
                            onClick={() => handleLeaveTeam(member.id)}
                            className="flex items-center gap-1 rounded border px-2 py-0.5 text-xs text-muted-foreground hover:bg-muted"
                            title="Leave team"
                          >
                            <LogOut className="h-3 w-3" />
                            Leave
                          </button>
                        )}
                        {userRole === "ADMIN" && member.user.id !== session?.user?.id && (
                          <button
                            onClick={() => handleRemoveMember(member.id)}
                            className="rounded p-1 text-red-500 hover:bg-red-50 dark:hover:bg-red-900/20"
                            title="Remove member"
                            aria-label="Remove member"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {/* Pending Invitations (Admin only) */}
              {userRole === "ADMIN" && pendingInvitations.length > 0 && (
                <div className="rounded-xl border bg-card p-6">
                  <h2 className="mb-4 flex items-center gap-2 text-lg font-semibold">
                    <Mail className="h-5 w-5 text-amber-500" />
                    Pending Invitations
                  </h2>

                  <div className="space-y-3">
                    {pendingInvitations.map((invite) => (
                      <div
                        key={invite.id}
                        className="flex items-center justify-between rounded-lg border border-dashed p-3"
                      >
                        <div>
                          <p className="font-medium">{invite.email}</p>
                          <p className="text-sm text-muted-foreground">
                            Expires {new Date(invite.expiresAt).toLocaleDateString()}
                          </p>
                        </div>
                        <div className="flex items-center gap-2">
                          <button
                            onClick={() => handleCopyInviteLink(invite.token)}
                            className="flex items-center gap-1 rounded-md border px-2 py-1 text-sm hover:bg-muted"
                          >
                            {copiedLink === invite.token ? (
                              <>
                                <Check className="h-4 w-4 text-green-500" />
                                Copied!
                              </>
                            ) : (
                              <>
                                <Copy className="h-4 w-4" />
                                Copy Link
                              </>
                            )}
                          </button>
                          <button
                            onClick={() => handleRevokeInvite(invite.id, invite.email)}
                            className="rounded p-1 text-red-500 hover:bg-red-50 dark:hover:bg-red-900/20"
                            title="Revoke invitation"
                            aria-label="Revoke invitation"
                          >
                            <X className="h-4 w-4" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* Sidebar */}
            <div className="space-y-6">
              {/* Invite Member (Admin only) */}
              {userRole === "ADMIN" && (
                <div className="rounded-xl border bg-card p-6">
                  <h2 className="mb-4 flex items-center gap-2 text-lg font-semibold">
                    <UserPlus className="h-5 w-5 text-teal-500" />
                    Invite Member
                  </h2>

                  <form onSubmit={handleInvite} className="space-y-4">
                    <div>
                      <label className="mb-1 block text-sm font-medium">Email</label>
                      <input
                        type="email"
                        value={inviteEmail}
                        onChange={(e) => setInviteEmail(e.target.value)}
                        placeholder="colleague@company.com"
                        className="w-full rounded-md border bg-background px-3 py-2 text-sm"
                        required
                      />
                    </div>

                    <div>
                      <label className="mb-1 block text-sm font-medium">Role</label>
                      <select
                        value={inviteRole}
                        onChange={(e) => setInviteRole(e.target.value as "ADMIN" | "MEMBER")}
                        className="w-full rounded-md border bg-background px-3 py-2 text-sm"
                      >
                        <option value="MEMBER">Member</option>
                        <option value="ADMIN">Admin</option>
                      </select>
                    </div>

                    {inviteError && (
                      <p className="text-sm text-red-500">{inviteError}</p>
                    )}
                    {inviteSuccess && (
                      <p className="text-sm text-green-500">{inviteSuccess}</p>
                    )}

                    <Button type="submit" disabled={inviting} className="w-full">
                      {inviting ? (
                        <>
                          <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                          Sending...
                        </>
                      ) : (
                        <>
                          <Mail className="mr-2 h-4 w-4" />
                          Send Invitation
                        </>
                      )}
                    </Button>
                  </form>
                </div>
              )}

              {/* Quick Stats */}
              <div className="rounded-xl border bg-card p-6">
                <h2 className="mb-4 flex items-center gap-2 text-lg font-semibold">
                  <Settings className="h-5 w-5 text-teal-500" />
                  Team Info
                </h2>

                <div className="space-y-3 text-sm">
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">Current Members</span>
                    <span className="font-medium">{team?.members?.length || 0}</span>
                  </div>
                  {userRole === "ADMIN" && pendingInvitations.length > 0 && (
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">Pending Invites</span>
                      <span className="font-medium text-amber-500">
                        {pendingInvitations.length}
                      </span>
                    </div>
                  )}
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">Seats</span>
                    <span className="font-medium">
                      {userRole === "ADMIN" && team?.maxSeats
                        ? `${(team.members?.length || 0) + pendingInvitations.length} of ${team.maxSeats} used`
                        : team?.maxSeats ?? "—"}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">Admins</span>
                    <span className="font-medium">
                      {team?.members?.filter(m => m.role === "ADMIN").length || 0}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">Created</span>
                    <span className="font-medium">
                      {team?.createdAt ? new Date(team.createdAt).toLocaleDateString() : "—"}
                    </span>
                  </div>
                </div>

                {userRole === "ADMIN" && (
                  <form onSubmit={handleSaveSeats} className="mt-4 space-y-2 border-t pt-4">
                    <label htmlFor="team-seats" className="block text-sm font-medium">
                      Seat count
                    </label>
                    <p className="text-xs text-muted-foreground">
                      Members plus pending invitations cannot go over this number.
                    </p>
                    <div className="flex gap-2">
                      <input
                        id="team-seats"
                        type="number"
                        min={3}
                        value={seatsInput}
                        onChange={(e) => setSeatsInput(e.target.value)}
                        className="w-24 rounded-md border bg-background px-3 py-1.5 text-sm"
                      />
                      <Button type="submit" size="sm" variant="outline" disabled={savingSeats}>
                        {savingSeats ? <Loader2 className="h-4 w-4 animate-spin" /> : "Save"}
                      </Button>
                    </div>
                    {seatsError && <p className="text-sm text-red-500">{seatsError}</p>}
                  </form>
                )}
              </div>

              {/* SSO Settings (Admin only) */}
              {userRole === "ADMIN" && team?.id && (
                <SSOConfigPanel teamId={team.id} />
              )}

              {/* Danger zone (Admin only) */}
              {userRole === "ADMIN" && team && (
                <div className="rounded-xl border border-red-500/40 bg-card p-6">
                  <h2 className="mb-2 flex items-center gap-2 text-lg font-semibold text-red-500">
                    <Trash2 className="h-5 w-5" />
                    Delete Team
                  </h2>
                  <p className="mb-4 text-sm text-muted-foreground">
                    Removes the team, its members list and its pending invitations. This cannot be undone.
                  </p>
                  <Button variant="destructive" className="w-full" onClick={handleDeleteTeam}>
                    Delete team
                  </Button>
                </div>
              )}
            </div>
          </div>
        </div>
      </main>

      <Footer />
    </div>
  );
}

