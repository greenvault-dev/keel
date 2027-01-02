import { InvariantError } from "@keel-kit/result/invariant";
import { asPart, type Content, escape, type Part, render, trusted, words } from "./html.ts";
import { type FoldPrint, foldOut } from "./parts.ts";

/** A drawn strip, and where on it the sound starts and ends, as fractions of its width. */
export interface Strip {
  readonly drawing: Part;
  readonly from: number;
  readonly to: number;
}

export interface ListeningClip {
  readonly name: string;
  /** A short fact beside the name, such as "6 of 9". */
  readonly note?: string;
  /** A data URL in a report file. An app may pass any URL its own policy allows. Left out, the strip has no button. */
  readonly sound?: string;
  readonly strip: Strip;
  readonly narrow?: Strip;
  /** Drawn at `paperWidth`, for print and for screens between a phone and a desktop. */
  readonly paper?: Strip;
  /** The language of the words when it is not that of the page, such as "de". */
  readonly lang?: string;
  /** The second of the sound at which the strip's clock reads 0:00, so that the words show the same times. Default 0. */
  readonly zero?: number;
  /** The words, each from its second in the sound. */
  readonly lines: readonly {
    readonly at: number;
    readonly speaker: string;
    readonly text: string;
    readonly translation?: string;
  }[];
}

export interface ListeningOptions {
  /** Unique on the page. */
  readonly id: string;
  readonly clips: readonly ListeningClip[];
  readonly listen: string;
  readonly stop: string;
  /** The title of the fold-out with the words. */
  readonly read: string;
  /** What paper shows of the words. */
  readonly print: FoldPrint;
}

function clock(seconds: number): string {
  const whole = Math.round(Math.abs(seconds)); // as under a strip
  return `${seconds < 0 && whole > 0 ? "−" : ""}${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

function strip(view: Strip, on: readonly string[]): string {
  const { from, to } = view;
  if (!(from >= 0 && from < to && to <= 1.001))
    throw new InvariantError(
      `A strip says where its sound runs in fractions of its width, from 0 to 1, but got ${from} to ${to}.`,
    );
  return (
    `<div class="kr-drawing kr-strip" data-on="${on.join(" ")}" data-from="${from}" data-to="${to}">` +
    `${asPart(view.drawing).html}<i class="kr-playhead" hidden></i></div>`
  );
}

/**
 * Strips one below the other, each with a small button that plays its sound. Press a strip or a line of the words to
 * hear it from there. Without a script the strips and the words are still there.
 */
export function listening(o: ListeningOptions): Part {
  const id = escape(o.id);
  const rows = o.clips.map((clip, i) => {
    const on = ["wide", ...(clip.narrow ? [] : ["narrow"]), ...(clip.paper ? [] : ["paper"])];
    const button =
      clip.sound === undefined
        ? ""
        : `<button type="button" hidden data-stop="${escape(o.stop)}" aria-describedby="${id}-${i}">${escape(o.listen)}</button>`;
    const sound =
      clip.sound === undefined ? "" : `<audio preload="none" src="${escape(clip.sound)}"></audio>`;
    return (
      `<div class="kr-listen-row" data-clip="${i}"><div class="kr-listen-name"><b id="${id}-${i}">${escape(clip.name)}</b>` +
      `${words("span", "kr-listen-note", clip.note)}${button}</div><div>` +
      `${strip(clip.strip, on)}${clip.narrow ? strip(clip.narrow, ["narrow"]) : ""}${clip.paper ? strip(clip.paper, ["paper"]) : ""}` +
      `<p class="kr-now" hidden></p></div>${sound}</div>`
    );
  });
  const read: Content[] = o.clips.map((clip, i) => {
    const lang = clip.lang === undefined ? "" : ` lang="${escape(clip.lang)}"`;
    const lines = clip.lines.map(
      (line) =>
        `<li><div class="kr-line" data-at="${line.at}"><span class="kr-at">${clock(line.at - (clip.zero ?? 0))}</span> <b>${escape(line.speaker)}</b> ` +
        `<span${lang}>${escape(line.text)}</span>${words("em", "kr-translation", line.translation)}</div></li>`,
    );
    return trusted(
      `<div class="kr-words" data-clip="${i}">${o.clips.length > 1 ? `<h4>${escape(clip.name)}</h4>` : ""}<ol>${lines.join("")}</ol></div>`,
    );
  });
  const text = foldOut({
    title: o.read,
    print: o.print,
    children: trusted(`<div class="kr-words-columns">${render(read).html}</div>`),
  });
  return {
    ...text,
    ids: [o.id],
    html: `<div class="kr-listen">${rows.join("")}${text.html}</div>`,
    sound: o.clips.some((clip) => clip.sound !== undefined),
  };
}

export const LISTEN_CSS: string = `
.kr-listen-row{display:grid;grid-template-columns:minmax(0,1fr);gap:var(--ui-space-2);align-items:center;padding:var(--ui-space-3) 0}
.kr-listen-row+.kr-listen-row{border-top:1px solid var(--ui-color-line)}
.kr-listen-name{display:flex;flex-wrap:wrap;gap:0 var(--ui-space-2);align-items:baseline}
.kr-listen-note{font-size:var(--ui-text-label-size);color:var(--ui-color-fg-muted)}
.kr-listen-name button{flex-basis:100%;padding:var(--ui-space-1) 0;border:0;background:none;color:var(--ui-color-accent);font:inherit;font-size:var(--ui-text-label-size);text-align:left;text-decoration:underline;text-underline-offset:3px;cursor:pointer}
.kr-listen [hidden]{display:none}
.kr-strip{position:relative}
.kr-strip[data-ready],.kr-line[role]{cursor:pointer}
.kr-playhead{position:absolute;inset-block:0;border-left:2px solid var(--ui-color-accent);pointer-events:none}
.kr-now{font-size:var(--ui-text-label-size);line-height:1.5;height:1.5em;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;color:var(--ui-color-fg-muted)}
.kr-words-columns{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,240px),1fr));gap:var(--ui-space-5)}
.kr-words h4{margin:0 0 var(--ui-space-2);font-size:inherit}
.kr-words ol{list-style:none;margin:0;padding:0;font-size:var(--ui-text-callout-size)}
.kr-line{padding:var(--ui-space-1) var(--ui-space-2);border-radius:var(--ui-radius-inline)}
.kr-line[aria-current]{background:var(--ui-color-selection)}
.kr-line:focus-visible{outline:2px solid var(--ui-color-focus)}
.kr-at{font-variant-numeric:tabular-nums;color:var(--ui-color-fg-muted)}
.kr-translation{display:block;color:var(--ui-color-fg-muted)}
@media print{.kr-listen :is(button,.kr-playhead,.kr-now){display:none}.kr-line{padding-inline:0}}`.trim();

/** Plays the sound of `listening` parts. `reportFile` adds it by itself; a page of your own runs it once after the report. */
export const LISTEN_SCRIPT: string = `(()=>{let playing=null;
for(const box of document.querySelectorAll(".kr-listen"))for(const row of box.querySelectorAll(".kr-listen-row")){
const sound=row.querySelector("audio");if(!sound)continue;const button=row.querySelector("button"),now=row.querySelector(".kr-now"),name=button.textContent;
const lines=[...box.querySelectorAll('.kr-words[data-clip="'+row.dataset.clip+'"] .kr-line')],strips=[...row.querySelectorAll(".kr-strip")];
let frame=0;const show=()=>{const t=sound.currentTime,f=t/(sound.duration||Infinity);
for(const s of strips){const h=s.querySelector(".kr-playhead"),a=+s.dataset.from,b=+s.dataset.to;h.hidden=false;h.style.left=100*(a+(b-a)*f)+"%"}
let line=null;for(const l of lines)if(+l.dataset.at<=t+.05)line=l;
for(const l of lines)l===line?l.setAttribute("aria-current","true"):l.removeAttribute("aria-current");
now.textContent=line?line.children[1].textContent+": "+line.children[2].textContent:"";
if(!sound.paused)frame=requestAnimationFrame(show)};
const stop=()=>{sound.pause();cancelAnimationFrame(frame);button.textContent=name;now.textContent="";for(const s of strips)s.querySelector(".kr-playhead").hidden=true;for(const l of lines)l.removeAttribute("aria-current");if(playing===stop)playing=null};
const play=at=>{if(playing&&playing!==stop)playing();playing=stop;const go=()=>{sound.currentTime=Math.min(at,sound.duration-.05);sound.play().then(show,stop)};
button.textContent=button.dataset.stop;if(sound.readyState>0)go();else{sound.addEventListener("loadedmetadata",go,{once:true});sound.load()}};
sound.onended=stop;button.hidden=now.hidden=false;button.onclick=()=>playing===stop?stop():play(0);
for(const s of strips){s.dataset.ready="";s.onclick=e=>{const r=s.getBoundingClientRect(),a=+s.dataset.from,b=+s.dataset.to,f=((e.clientX-r.left)/r.width-a)/(b-a);const at=d=>Math.max(0,Math.min(1,f))*d;if(sound.readyState>0)play(at(sound.duration));else{sound.addEventListener("loadedmetadata",()=>play(at(sound.duration)),{once:true});sound.load()}}}
for(const l of lines){l.setAttribute("role","button");l.tabIndex=0;l.onclick=()=>play(+l.dataset.at);l.onkeydown=e=>{if(e.key==="Enter"||e.key===" "){e.preventDefault();play(+l.dataset.at)}}}}
document.addEventListener("change",()=>playing&&playing())})();`;
