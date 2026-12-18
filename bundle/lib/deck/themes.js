// Four business themes. Colours are hex without "#" (pptxgenjs format);
// the HTML renderer adds the "#".

const FONT = "Microsoft YaHei"; // default CJK UI font in Windows Office / WPS; Mac substitutes PingFang

export const THEMES = {
  blue: {
    id: "blue",
    name: "商务蓝",
    font: FONT,
    bg: "FFFFFF",
    text: "1F2937",
    muted: "6B7280",
    line: "E5E7EB",
    surface: "F3F6FB",
    primary: "1F4E9E",
    primarySoft: "E8EEF8",
    accent: "2F80ED",
    onPrimary: "FFFFFF",
    coverBg: "1F4E9E",
    coverText: "FFFFFF",
    coverAccent: "7FB3FF",
  },
  red: {
    id: "red",
    name: "稳重红",
    font: FONT,
    bg: "FFFFFF",
    text: "262626",
    muted: "737373",
    line: "E7E5E4",
    surface: "FAF6F5",
    primary: "A61B1B",
    primarySoft: "F8E9E7",
    accent: "D9822B",
    onPrimary: "FFFFFF",
    coverBg: "A61B1B",
    coverText: "FFFFFF",
    coverAccent: "F3C77A",
  },
  green: {
    id: "green",
    name: "清新绿",
    font: FONT,
    bg: "FFFFFF",
    text: "1F2933",
    muted: "64748B",
    line: "E2E8F0",
    surface: "F1F8F7",
    primary: "0F766E",
    primarySoft: "E1F2EF",
    accent: "14B8A6",
    onPrimary: "FFFFFF",
    coverBg: "0F766E",
    coverText: "FFFFFF",
    coverAccent: "99F6E4",
  },
  night: {
    id: "night",
    name: "深邃夜",
    font: FONT,
    bg: "0F172A",
    text: "E2E8F0",
    muted: "94A3B8",
    line: "334155",
    surface: "1E293B",
    primary: "38BDF8",
    primarySoft: "172A40",
    accent: "A78BFA",
    onPrimary: "0F172A",
    coverBg: "0B1222",
    coverText: "F8FAFC",
    coverAccent: "38BDF8",
  },
};

export const DEFAULT_THEME = "blue";

export function getTheme(id) {
  return THEMES[id] || THEMES[DEFAULT_THEME];
}
