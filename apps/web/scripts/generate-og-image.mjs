import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Resvg } from "@resvg/resvg-js";
import satori from "satori";

const SIZE = { width: 1200, height: 630 };
const scriptPath = fileURLToPath(import.meta.url);
const fontPath = fileURLToPath(new URL("../assets/fonts/noto-sans-sc-og.ttf", import.meta.url));
const outputPath = fileURLToPath(new URL("../assets/opengraph-image.png", import.meta.url));

function isUpToDate() {
  try {
    const outStat = statSync(outputPath);
    const fontStat = statSync(fontPath);
    const scriptStat = statSync(scriptPath);
    return outStat.size > 0 && outStat.mtimeMs >= fontStat.mtimeMs && outStat.mtimeMs >= scriptStat.mtimeMs;
  } catch {
    return false;
  }
}

export async function ensureOgImage() {
  if (isUpToDate()) return outputPath;
  const font = readFileSync(fontPath);
  const svg = await satori(
    {
      type: "div",
      props: {
        style: {
          alignItems: "stretch",
          background: "#f8f8f8",
          color: "#1c1c1e",
          display: "flex",
          fontFamily: "Noto Sans SC",
          height: "100%",
          padding: "72px",
          width: "100%",
        },
        children: {
          type: "div",
          props: {
            style: {
              borderLeft: "2px solid #1c1c1e",
              display: "flex",
              flexDirection: "column",
              justifyContent: "space-between",
              paddingLeft: "44px",
              width: "100%",
            },
            children: [
              {
                type: "div",
                props: {
                  style: { display: "flex", fontSize: 28, letterSpacing: "0.08em" },
                  children: "CHEN YUAN · AGENT ENGINEERING",
                },
              },
              {
                type: "div",
                props: {
                  style: { display: "flex", flexDirection: "column" },
                  children: [
                    {
                      type: "div",
                      props: {
                        style: { display: "flex", fontSize: 76, fontWeight: 600, letterSpacing: "-0.05em" },
                        children: "运行中的工程档案",
                      },
                    },
                    {
                      type: "div",
                      props: {
                        style: { color: "#656568", display: "flex", fontSize: 30, marginTop: "24px" },
                        children: "持续输入 · 独立判断 · 真实构建",
                      },
                    },
                  ],
                },
              },
              {
                type: "div",
                props: {
                  style: { display: "flex", fontSize: 24 },
                  children: "default-coder.lovemyrmb.cn",
                },
              },
            ],
          },
        },
      },
    },
    {
      ...SIZE,
      fonts: [{ data: font, name: "Noto Sans SC", style: "normal", weight: 600 }],
    },
  );
  const png = new Resvg(svg, { fitTo: { mode: "width", value: SIZE.width } }).render().asPng();
  mkdirSync(path.dirname(outputPath), { recursive: true });
  const temporary = `${outputPath}.${process.pid}.tmp`;
  writeFileSync(temporary, png);
  renameSync(temporary, outputPath);
  return outputPath;
}

await ensureOgImage();
