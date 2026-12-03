/**
 * @file src/app/content/pageLanguageDetection.ts
 * 文件职责：按沉浸式翻译 1.35.4 的正文检测、候选投票和页面声明权重判定原文语言。
 * 主要内容：清理地址、结合本地模型与中日韩文字占比识别正文，按运行宿主与页面声明的权重裁决冲突，未知结果交给调用方重试。
 * 模块边界：仅在本地读取可见正文，使用浏览器现有语言能力或脚本版的本地分类器。
 */
import {normalizeDetectedLanguageCode} from '@/src/core/language/codes';
import {simplifiedOnlyCharacters, traditionalOnlyCharacters} from '@/src/core/language/chineseVariants';
import {identifyTextLanguage} from '@/src/core/language/identify';
import {detectBrowserLanguage} from '@/src/platform/browser/languageDetection';

type Detector = { detect(text: string): Promise<{detectedLanguage: string; confidence: number}[]>; destroy(): void };
type Model = {availability(): Promise<string>; create(): Promise<Detector>};
let model: Promise<Detector | undefined> | undefined;
let variants: {simplified: Set<string>; traditional: Set<string>} | undefined;

/** 等待本地能力的有限时间，并在返回后清理计时器。 */
async function bounded<T>(work: Promise<T>, ms: number): Promise<T | undefined> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        return await Promise.race([work, new Promise<undefined>(resolve => {timer = setTimeout(() => resolve(undefined), ms);})]);
    } catch { return undefined; }
    finally { clearTimeout(timer); }
}

/** 只启用浏览器已安装的模型，避免自动翻译开关下载模型。 */
async function modelLanguage(text: string): Promise<string> {
    const api = (globalThis as typeof globalThis & {LanguageDetector?: Model}).LanguageDetector;
    if (!api) return '';
    model ??= bounded((async () => await api.availability() === 'available' ? api.create() : undefined)(), 500);
    const detector = await model;
    if (!detector) return '';
    const first = (await bounded(detector.detect(text), 1500))?.[0];
    return first && first.confidence >= 0.3 ? normalizeDetectedLanguageCode(first.detectedLanguage) : '';
}

/** 同时统计文字占比和简繁字形；标点、符号、数字和空白不参与比例。 */
async function cjkLanguage(text: string): Promise<string> {
    if (!/[\p{Script=Han}\p{Script=Hangul}ぁ-んァ-ン]/u.test(text)) return '';
    let scanned = 0;
    let letters = 0, han = 0, kana = 0, hangul = 0, scriptBalance = 0;
    for (const c of text) {
        if (++scanned === 32768) {
            scanned = 0;
            await new Promise<void>(resolve => setTimeout(resolve, 0));
        }
        if (/[\s\p{P}\p{S}\p{N}]/u.test(c)) continue;
        letters += c.length;
        if (/\p{Script=Han}/u.test(c)) {
            han++;
            variants ??= {simplified: new Set(simplifiedOnlyCharacters), traditional: new Set(traditionalOnlyCharacters)};
            scriptBalance += Number(variants.traditional.has(c)) - Number(variants.simplified.has(c));
        } else if (/[ぁ-んァ-ン]/u.test(c)) kana++;
        else if (/\p{Script=Hangul}/u.test(c)) hangul++;
    }
    if (hangul > letters * 0.1) return 'ko';
    if (kana > letters * 0.1) return 'ja';
    return han > letters * 0.2 ? (scriptBalance > 0 ? 'zh-Hant' : 'zh-Hans') : '';
}

/** 从扩展 API 取首选语言，脚本宿主缺少此接口时使用已有本地分类器。 */
async function localLanguage(text: string): Promise<string> {
    const detection = detectBrowserLanguage(text);
    if (detection) {
        const result = await bounded(detection, 1500) as {languages?: {language?: string}[]} | undefined;
        return normalizeDetectedLanguageCode(result?.languages?.[0]?.language);
    }
    const evidence = identifyTextLanguage(text);
    return evidence.status === 'identified' && evidence.languages.length === 1 ? evidence.languages[0]! : '';
}

/** 按原版顺序投票；长文本只有一个候选也可接受，短文本需要第二项证据或原生模型确认。 */
export async function detectBodyLanguage(raw: string): Promise<string> {
    const text = (raw.includes('](') ? raw.replace(/\[([^\[\]\n]+)\]\((?:[^()\\]|\\.|\([^()]*\))*\)/g, '$1') : raw)
        .replace(/<(?:https?:\/\/|www\.|mailto:)[^>\s]+>|\b(?:https?:\/\/|www\.|mailto:)[^\s<>"'`]+/gi, ' ')
        .replace(/[ \t]{2,}/g, ' ').replace(/ *\n */g, '\n').trim();
    if (!text) return '';
    const cjk = await cjkLanguage(text);
    let native = await modelLanguage(text);
    if (native === 'zh') native = cjk;
    const primary = native || (model && await model ? '' : await localLanguage(text));
    if (primary.startsWith('zh') && cjk.startsWith('zh')) return cjk;
    if (primary && primary === cjk) return primary;
    if (text.length <= 20 || (primary && cjk)) return native;
    if (primary.startsWith('zh')) return '';
    return primary || cjk;
}

const htmlPreferred = '[lang="he-IL"],[lang="nl-NL"],[lang="ar-SA"],[lang="fa-IR"],[lang="fi"],[lang="fi-FI"]';

/** 正文未知时保持未知；按原版语言声明规则、宿主和平票顺序裁决有效证据。 */
export async function detectDocumentLanguage(doc: Document): Promise<string> {
    const raw = doc.body?.innerText || doc.body?.textContent || '';
    const body = await detectBodyLanguage(raw);
    if (!body) return '';
    const html = normalizeDetectedLanguageCode(doc.documentElement.lang);
    if (!html || html === body) return body;
    const host = doc.location?.hostname || '';
    if (host === 'www.pixiv.net') return body;
    if (/^(?:[\w-]*onboarding)\.immersivetranslate\./.test(host) || doc.querySelector(htmlPreferred)) return html;
    const scriptHost = import.meta.env.BROWSER === 'userscript' || import.meta.env.BROWSER === 'safari';
    if (scriptHost && !['en', 'zh'].includes(doc.documentElement.lang.split('-')[0]!)) return html;
    return body;
}
