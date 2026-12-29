import { CopyButton } from '@apps/dashboard/src/lib/CopyButton.js';

// The pages of a preview with more than one (#1586), each with its URL. The
// first opens as the preview does, through its chat: `main`.
export function Pages({ pages, main }: { pages: Array<{ name: string; url: string }>; main: string | undefined }) {
  return pages.map(({ name, url }, i) =>
    /^https?:\/\//.test(url) ? (
      <div className="pvt-url" key={name}>
        <span className="m">{name}</span>
        <a className="url" href={i === 0 ? main : url} target="_blank" rel="noopener">
          {url.replace(/^https?:\/\//, '')}
        </a>
        <CopyButton text={url} label={`Copiar la URL de ${name}`} />
      </div>
    ) : null,
  );
}
