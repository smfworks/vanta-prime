import { Raster } from "./BotRail.js";
import type { Editor, Draft } from "../../botEditor.js";
import { slug } from "../../botTemplates.js";
import { Avatar } from "../ui/Avatar.js";
export function Preview({ draft: d, botId }: { draft: Draft; botId?: string }) {
  return (
    <div className="my-3 flex items-center gap-3 rounded-xl bg-vp-surface p-4 [overflow-wrap:anywhere]">
      {botId && d.identity.avatar.assetId ? (
        <Raster botId={botId} assetId={d.identity.avatar.assetId} />
      ) : (
        <Avatar name={d.identity.avatar.glyph || d.name || "◇"} accent={d.identity.accentColor} />
      )}
      <div>
        <strong>{d.name || "New bot"}</strong> · {d.identity.role}
        <p>{d.identity.tagline}</p>
        <small>{d.persona.starterPrompts.join(" · ")}</small>
      </div>
    </div>
  );
}
export function IdentityEditor({
  draft: d,
  change,
  upload,
}: Editor & { upload?: (pixels: string) => void }) {
  const i = d.identity;
  const patch = (fields: Partial<typeof i>) => change({ identity: { ...i, ...fields } });
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <label>
        Name
        <input
          required
          maxLength={80}
          value={d.name}
          onChange={(e) =>
            change({
              name: e.target.value,
              identity: { ...i, slug: i.slug === slug(d.name) ? slug(e.target.value) : i.slug },
            })
          }
        />
      </label>
      <label>
        Handle
        <input
          required
          pattern="[a-z0-9][a-z0-9_\-]{0,63}"
          value={i.slug}
          onChange={(e) => patch({ slug: e.target.value })}
        />
      </label>
      <label>
        Role
        <input maxLength={80} value={i.role} onChange={(e) => patch({ role: e.target.value })} />
      </label>
      <label>
        Tagline
        <input
          maxLength={140}
          value={i.tagline}
          onChange={(e) => patch({ tagline: e.target.value })}
        />
      </label>
      <label>
        Description
        <textarea
          required
          maxLength={1024}
          value={d.description}
          onChange={(e) => change({ description: e.target.value })}
        />
      </label>
      <label>
        Tags, comma separated
        <input
          value={i.tags.join(",")}
          onChange={(e) => patch({ tags: e.target.value ? e.target.value.split(",") : [] })}
        />
      </label>
      <label>
        Accent
        <input
          type="color"
          value={i.accentColor}
          onChange={(e) => patch({ accentColor: e.target.value })}
        />
      </label>
      <label>
        Avatar glyph
        <input
          value={i.avatar.glyph ?? ""}
          onChange={(e) => patch({ avatar: { kind: "glyph", glyph: e.target.value } })}
        />
      </label>
      {upload && (
        <label>
          Upload avatar (PNG or JPEG, up to 1 MB)
          <input
            type="file"
            accept="image/png,image/jpeg"
            onChange={async (e) => {
              const file = e.target.files?.[0];
              if (!file) return;
              try {
                if (file.size > 1000000 || !["image/png", "image/jpeg"].includes(file.type))
                  throw Error();
                const bitmap = await createImageBitmap(file, { resizeWidth: 64, resizeHeight: 64 });
                const canvas = document.createElement("canvas");
                canvas.width = canvas.height = 64;
                const c = canvas.getContext("2d")!;
                c.drawImage(bitmap, 0, 0);
                bitmap.close();
                upload(btoa(String.fromCharCode(...c.getImageData(0, 0, 64, 64).data)));
              } catch {
                alert("Choose a valid PNG or JPEG under 1 MB.");
              }
            }}
          />
        </label>
      )}
    </div>
  );
}
