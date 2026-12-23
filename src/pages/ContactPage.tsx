import { WirePublicShell } from '../components/WirePublicShell';
import { useT } from '../i18n/I18nProvider';
import { SITE_LEGAL, supportMailto } from '../legal/site';

export function ContactPage() {
  const t = useT();
  const c = t.contact;

  return (
    <WirePublicShell>
      <p className="nx-kicker mb-2">{c.eyebrow}</p>
      <h1 className="text-[1.75rem] font-semibold tracking-tight text-ink md:text-[2rem]">{c.title}</h1>
      <p className="mt-4 leading-relaxed text-ink-muted">{c.lead}</p>

      <section className="mt-12 grid gap-4 md:grid-cols-2">
        <article className="nx-card p-5">
          <h2 className="font-mono text-xs uppercase tracking-wider text-wire-blue">{c.supportTitle}</h2>
          <p className="mt-2 text-sm leading-relaxed text-ink-muted">{c.supportBody}</p>
          <p className="mt-4">
            <a className="font-mono text-sm text-wire-blue hover:underline" href={supportMailto(SITE_LEGAL.supportEmail)}>
              {SITE_LEGAL.supportEmail}
            </a>
          </p>
        </article>
        <article className="nx-card p-5">
          <h2 className="font-mono text-xs uppercase tracking-wider text-copper">{c.existingTitle}</h2>
          <p className="mt-2 text-sm leading-relaxed text-ink-muted">{c.existingBody}</p>
          <p className="mt-4">
            <a
              className="font-mono text-sm text-wire-blue hover:underline"
              href={supportMailto(SITE_LEGAL.existingContactEmail)}
            >
              {SITE_LEGAL.existingContactEmail}
            </a>
          </p>
        </article>
      </section>

      <section className="nx-card mt-8 p-6">
        <h2 className="text-xl font-semibold tracking-tight text-ink">{c.reviewTitle}</h2>
        <p className="mt-3 text-sm leading-relaxed text-ink-muted">{c.reviewBody}</p>
      </section>
    </WirePublicShell>
  );
}
