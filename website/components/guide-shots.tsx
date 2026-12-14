import { assetPath } from "@/lib/site";

const desktop = [
  ["desktop-feed", "收起阅读栏，浏览动态"],
  ["desktop-split", "同时查看列表和主帖"],
  ["desktop-reader", "收起列表，专注阅读主帖"],
] as const;
const android = [
  ["android-feed", "按分类或标签浏览动态"],
  ["android-discover", "切换今日和本周热门"],
] as const;

export function GuideShots({ mobile = false }: { mobile?: boolean }) {
  const shots = mobile ? android : desktop;
  return (
    <div className="mt-5 grid grid-cols-2 gap-3" style={{ maxWidth: mobile ? 472 : undefined, marginInline: "auto" }}>
      {shots.map(([id, caption], index) => {
        const url = assetPath(`/shots/v1.1.62/${id}.jpg`);
        return (
          <figure key={id} className={!mobile && index === 1 ? "col-span-2 row-start-1" : ""}>
            <a href={url} target="_blank" rel="noopener noreferrer" aria-label={`查看原图，${caption}`}>
              <img src={url} width={mobile ? 591 : 1280} height={mobile ? 1280 : 847}
                className="block h-auto w-full rounded-lg" loading="lazy" alt={caption} />
            </a>
            <figcaption className="mt-1.5 text-center text-sm" style={{ color: "var(--ink-2)" }}>{caption}</figcaption>
          </figure>
        );
      })}
    </div>
  );
}
