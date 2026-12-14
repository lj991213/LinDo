import { assetPath } from "@/lib/site";

type AppScreenshot = {
  light: string;
  dark: string;
  width: number;
  height: number;
  alt: string;
};

export const APP_SCREENSHOTS = {
  desktop: {
    light: "/shots/v1.1.62/desktop-light.webp",
    dark: "/shots/v1.1.62/desktop-dark.webp",
    width: 2480,
    height: 1640,
    alt: "macOS 上并排浏览开源推广列表和 LinDo 开源主帖",
  },
  phone: {
    light: "/shots/v1.1.62/phone-light.webp",
    dark: "/shots/v1.1.62/phone-dark.webp",
    width: 1080,
    height: 2340,
    alt: "Android 手机单栏阅读 LinDo 开源主帖",
  },
  fold: {
    light: "/shots/v1.1.62/fold-light.webp",
    dark: "/shots/v1.1.62/fold-dark.webp",
    width: 2076,
    height: 2152,
    alt: "折叠屏展开后，左侧浏览动态，右侧阅读 LinDo 开源主帖",
  },
  tablet: {
    light: "/shots/v1.1.62/tablet-light.webp",
    dark: "/shots/v1.1.62/tablet-dark.webp",
    width: 2560,
    height: 1600,
    alt: "Android 平板横屏浏览动态与 LinDo 开源主帖",
  },
} as const satisfies Record<string, AppScreenshot>;

export type ScreenshotKey = keyof typeof APP_SCREENSHOTS;

export function ThemeScreenshot({ shot }: { shot: AppScreenshot }) {
  return (
    <span className="theme-shot">
      {(["light", "dark"] as const).map(theme => (
        <img key={theme} className={`theme-shot-${theme}`} src={assetPath(shot[theme])} alt={shot.alt}
          width={shot.width} height={shot.height} decoding="async" loading="lazy" />
      ))}
    </span>
  );
}
