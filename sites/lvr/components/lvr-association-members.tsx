"use client";

import { useEffect, useState, type FormEvent } from "react";

type Connection = { endpoint: string; configured: boolean; healthy: boolean; checkedAt: string | null };
type Member = { key: string; memberId: string; displayName: string; email?: string; phone?: string; licenseNumber?: string; officeName?: string; status?: string; sourceUpdatedAt?: string; sourceSyncedAt?: string };
type Page = { items: Member[]; offset: number; hasMore: boolean };

async function request<T>(action?: string, input?: object): Promise<T> {
  const response = await fetch("/api/lvr/association-mcp", {
    cache: "no-store",
    ...(action ? { method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify({action,input}) } : {}),
  });
  const result = await response.json() as {ok?: boolean; data?: T; error?: {message?: string}};
  if (!response.ok || !result.ok || result.data === undefined) throw new Error(result.error?.message || "The association directory could not be reached.");
  return result.data;
}

export default function LvrAssociationMembers() {
  const [connection, setConnection] = useState<Connection | null>(null);
  const [endpoint, setEndpoint] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [query, setQuery] = useState("");
  const [searched, setSearched] = useState("");
  const [page, setPage] = useState<Page | null>(null);
  const [busy, setBusy] = useState("loading");
  const [error, setError] = useState("");

  useEffect(() => {
    let mounted = true;
    async function load() {
      try {
        const saved = await request<Connection>();
        if (!mounted) return;
        setConnection(saved);
        setEndpoint(saved.endpoint);
        if (saved.configured) {
          const checked = await request<Connection>("check");
          if (mounted) setConnection(checked);
        }
      } catch (cause) {
        if (mounted) setError(cause instanceof Error ? cause.message : "Connection check failed.");
      } finally {
        if (mounted) setBusy("");
      }
    }
    void load();
    return () => { mounted = false; };
  }, []);

  async function connect(event: FormEvent) {
    event.preventDefault();
    setError("");
    setBusy("connect");
    try {
      const action = apiKey ? "save" : "check";
      const next = await request<Connection>(action, action === "save" ? {endpoint,apiKey} : undefined);
      setConnection(next);
      setEndpoint(next.endpoint);
      setApiKey("");
      setPage(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Connection check failed.");
    } finally {
      setBusy("");
    }
  }

  async function search(text: string, offset = 0) {
    setError("");
    setBusy("search");
    setPage(null);
    setSearched(text);
    try {
      if (/^\d+$/.test(text)) {
        const member = await request<Member>("lookup", {memberId:text});
        setPage({items:[member],offset:0,hasMore:false});
      } else {
        setPage(await request<Page>("search", {q:text,offset}));
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Member search failed.");
    } finally {
      setBusy("");
    }
  }

  return <div className="member-directory">
    <div className="page-heading"><div><h1>Connect to your members</h1><p className="page-subtitle">Verify your association’s MCP connection, then search its member directory.</p></div></div>
    <form className="panel" onSubmit={connect}>
      <div className="panel-body grid gap-4">
        <label className="grid gap-1 font-semibold">MCP server URL
          <input type="url" required value={endpoint} onChange={event => setEndpoint(event.target.value)} placeholder="https://your-server.example/mcp" className="rounded-md border px-3 py-2"/>
        </label>
        <label className="grid gap-1 font-semibold">API key
          <input type="password" required={!connection?.configured || endpoint !== connection.endpoint} autoComplete="new-password" value={apiKey} onChange={event => setApiKey(event.target.value)} placeholder={connection?.configured ? "Key configured. Enter a replacement to change it." : "Enter the association API key"} className="rounded-md border px-3 py-2"/>
        </label>
        <div className="flex flex-wrap items-center gap-3">
          <button type="submit" className="button primary" disabled={!!busy}>{busy === "connect" ? "Checking…" : apiKey || !connection?.configured ? "Connect and verify" : "Check connection"}</button>
          <span role="status" className={`badge ${connection?.healthy ? "good" : "neutral"}`}>{connection?.healthy ? "Healthy · Member search verified" : busy === "loading" ? "Checking connection…" : connection?.configured ? "Verification needed" : "Not connected"}</span>
        </div>
      </div>
    </form>
    {error && <p className="note-box amber" role="alert">{error}</p>}
    {connection?.healthy && <section className="panel mt-5"><div className="panel-body grid gap-4">
      <form className="flex items-end gap-3" onSubmit={event => {event.preventDefault();void search(query.trim());}}>
        <label className="grid flex-1 gap-1 font-semibold">Find a member
          <input type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder="Member name or MLS ID" className="rounded-md border px-3 py-2"/>
        </label>
        <button className="button primary" disabled={!!busy || query.trim().length < 2} type="submit">{busy === "search" ? "Searching…" : "Search"}</button>
      </form>
      {page?.items.length === 0 && <p role="status">No matching members.</p>}
      {page?.items.map(member => <article key={member.key} className="rounded-md border p-4">
        <h2 className="font-semibold">{member.displayName || member.memberId}</h2>
        <dl className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
          {Object.entries({"MLS ID":member.memberId,"Office":member.officeName,"License":member.licenseNumber,"Status":member.status,"Email":member.email,"Phone":member.phone,"Source updated":member.sourceUpdatedAt,"Last synced":member.sourceSyncedAt}).map(([label,value]) => <div key={label}><dt className="font-semibold">{label}</dt><dd className="break-all">{value || "Not supplied"}</dd></div>)}
        </dl>
      </article>)}
      {page && (page.offset > 0 || page.hasMore) && <div className="flex gap-3">
        <button className="button" disabled={!!busy || page.offset === 0} onClick={() => void search(searched, Math.max(0,page.offset-20))}>Previous</button>
        <button className="button" disabled={!!busy || !page.hasMore} onClick={() => void search(searched,page.offset+20)}>Next</button>
      </div>}
    </div></section>}
  </div>;
}
