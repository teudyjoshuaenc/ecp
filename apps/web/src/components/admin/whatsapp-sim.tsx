'use client';

import Image from 'next/image';
import { useCallback, useEffect, useRef, useState } from 'react';
import { adminApi, type AdminProperty, type SimThread } from '@/lib/api';

const DEFAULT_PHONE = '0005550001';

const STATE_LABEL: Record<string, string> = {
  IDLE: 'Sin conversación',
  MENU: 'En el menú',
  RENTAL_DATES: 'Esperando fechas',
  RENTAL_GUESTS: 'Esperando cantidad de personas',
  RENTAL_PICK_PROPERTY: 'Eligiendo propiedad',
  SOCIAL_IDENTIFY: 'Identificando la publicación',
  EVENT_DETAILS: 'Detalles del evento',
  EVENT_PICK_PACKAGE: 'Eligiendo paquete',
  BUFFET_DETAILS: 'Detalles del buffet',
  RESERVATION_LOOKUP: 'Consultando una reserva',
  PROVIDER_SIGNUP: 'Alta de proveedor',
  HANDED_OFF: 'Entregado a un asesor',
};

/**
 * A chat window onto the real bot.
 *
 * Nothing here re-implements the conversation: typing a message posts it as an
 * inbound webhook would arrive, and the replies come back out of the message
 * log. What the panel adds over reading dry-run log lines is the state — the
 * bot going quiet after a handoff looks identical to a bug until you can see
 * that the thread was assigned to a human.
 */
export function WhatsappSim({ token }: { token: string }) {
  const [thread, setThread] = useState<SimThread | null>(null);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [catalog, setCatalog] = useState<AdminProperty[]>([]);
  const log = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    try {
      setThread(await adminApi.simThread(token, DEFAULT_PHONE));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Error cargando el hilo');
    }
  }, [token]);

  useEffect(() => {
    void load();
  }, [load]);

  // The bot only ever offers ACTIVE properties, so seeing which ones are still
  // drafts explains an "incomplete" catalogue without opening another tab.
  useEffect(() => {
    adminApi
      .properties(token, { pageSize: 50 })
      .then((res) => setCatalog(res.data))
      .catch(() => setCatalog([]));
  }, [token]);

  useEffect(() => {
    // Scroll the log itself rather than an anchor: scrollIntoView moves the
    // page too, dragging the whole panel around on every reply.
    const el = log.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [thread?.messages.length]);

  async function send(event: React.FormEvent) {
    event.preventDefault();
    const text = draft.trim();
    if (!text || sending) return;

    setSending(true);
    setDraft('');
    try {
      setThread(await adminApi.simSend(token, DEFAULT_PHONE, text));
      setError(null);
    } catch (e) {
      // Put the text back: retyping a lost message is the worst part of a
      // flaky chat box.
      setDraft(text);
      setError(e instanceof Error ? e.message : 'No se pudo enviar');
    } finally {
      setSending(false);
    }
  }

  async function reset() {
    setSending(true);
    try {
      setThread(await adminApi.simReset(token, DEFAULT_PHONE));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo reiniciar');
    } finally {
      setSending(false);
    }
  }

  const messages = thread?.messages ?? [];

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_18rem]">
    <section className="min-w-0">
      <header className="mb-3 flex items-end justify-between gap-4">
        <div>
          <h2 className="font-semibold">Simulador de WhatsApp</h2>
          <p className="text-xs text-[var(--muted)]">
            Huésped ficticio {DEFAULT_PHONE}. No sale ningún mensaje real.
          </p>
        </div>
        <button
          onClick={reset}
          disabled={sending}
          className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm hover:bg-black/5 disabled:opacity-50"
        >
          Reiniciar hilo
        </button>
      </header>

      <div className="mb-3 flex flex-wrap items-center gap-2 text-xs">
        <span className="rounded-full bg-black/5 px-2.5 py-1">
          Estado: {thread?.state ? (STATE_LABEL[thread.state] ?? thread.state) : 'Sin conversación'}
        </span>
        {thread?.assignedToHuman ? (
          <span className="rounded-full bg-amber-100 px-2.5 py-1 text-amber-900">
            Asignado a un asesor — el bot dejó de responder a propósito
          </span>
        ) : null}
      </div>

      {error ? (
        <p className="mb-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>
      ) : null}

      <div
        ref={log}
        className="h-[26rem] overflow-y-auto rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
        {messages.length === 0 ? (
          <p className="grid h-full place-items-center text-sm text-[var(--muted)]">
            Escribe algo para arrancar la conversación.
          </p>
        ) : (
          <ul className="flex flex-col gap-2">
            {messages.map((m) => (
              <li
                key={m.id}
                className={`max-w-[80%] rounded-2xl px-3 py-2 text-sm ${
                  m.direction === 'INBOUND'
                    ? 'self-end bg-emerald-100 text-emerald-950'
                    : 'self-start bg-black/5'
                }`}
              >
                {m.imageUrl ? (
                  <div className="relative mb-1 h-40 w-56 overflow-hidden rounded-lg">
                    <Image
                      src={m.imageUrl}
                      alt={m.body ?? 'Foto enviada'}
                      fill
                      sizes="320px"
                      className="object-cover"
                    />
                  </div>
                ) : null}
                <span className="whitespace-pre-wrap">{formatWhatsapp(m.body)}</span>
              </li>
            ))}
          </ul>
        )}
      </div>

      <form onSubmit={send} className="mt-3 flex gap-2">
        <input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder="Escribe como si fueras el huésped…"
          className="flex-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm"
        />
        <button
          type="submit"
          disabled={sending || !draft.trim()}
          className="rounded-lg bg-[var(--brand)] px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
        >
          Enviar
        </button>
      </form>
    </section>

      <aside className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
        <h3 className="text-sm font-semibold">Catálogo</h3>
        <p className="mb-3 text-xs text-[var(--muted)]">
          El bot solo ofrece las <strong>ACTIVE</strong>. La opción 7 del menú manda todas con
          foto, sin mirar disponibilidad.
        </p>

        {catalog.length === 0 ? (
          <p className="text-xs text-[var(--muted)]">Sin propiedades.</p>
        ) : (
          <ul className="flex flex-col gap-2 text-xs">
            {catalog.map((p) => (
              <li key={p.id} className="rounded-lg border border-[var(--border)] px-2.5 py-2">
                <div className="flex items-start justify-between gap-2">
                  <span className="font-medium">{p.name}</span>
                  <span
                    className={`shrink-0 rounded-full px-1.5 py-0.5 text-[10px] ${
                      p.status === 'ACTIVE'
                        ? 'bg-emerald-100 text-emerald-900'
                        : 'bg-neutral-200 text-neutral-700'
                    }`}
                  >
                    {p.status}
                  </span>
                </div>
                <p className="mt-0.5 text-[var(--muted)]">
                  {p.city ?? 'sin ciudad'} · {p.capacity} personas · {p.photos?.length ?? 0} fotos
                </p>
              </li>
            ))}
          </ul>
        )}
      </aside>
    </div>
  );
}

/**
 * WhatsApp renders *asterisks* as bold. Showing them raw would make the
 * simulator lie about the one thing it exists to show — what the guest sees.
 * Built as React nodes rather than injected HTML: the text comes from the
 * database and is not ours to trust as markup.
 */
function formatWhatsapp(body: string | null) {
  if (!body) return null;

  return body.split(/(\*[^*\n]+\*)/g).map((part, i) =>
    part.startsWith('*') && part.endsWith('*') && part.length > 2 ? (
      <strong key={i}>{part.slice(1, -1)}</strong>
    ) : (
      part
    ),
  );
}
