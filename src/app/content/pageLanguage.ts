/**
 * @file src/app/content/pageLanguage.ts
 * 文件职责：为自动翻译和弹窗提供同一份文档原文语言证据。
 * 主要内容：按可见正文与文档语言声明加权判定；按页面身份缓存，
 * 在路由或根语言变化后重新判断。异步填充的页面限次重试，普通属性和鼠标事件不触发检测。
 * 模块边界：只读 DOM，复用本地语言识别器，不向翻译服务发送页面样本。
 */
import {getAutoTranslationPageIdentity} from './pageAvailability';
import {isLanguageCodeMatch, normalizeDetectedLanguageCode} from '@/src/core/language/codes';
import {detectDocumentLanguage} from './pageLanguageDetection';

/** 同一文档身份共用一次异步检测，缓存原文语言；翻译期间不读取译文。 */
export function createPageLanguageReader(doc: Document, identity: () => string, translated: () => boolean) {
    type Entry = {page: string; declared: string; language?: string; pending: Promise<string>};
    let cached: Entry | undefined;

    /** 迟到的检测结果不跨路由、根语言或读者代次生效。 */
    function current(entry: Entry) {
        return cached === entry && entry.page === identity() && entry.declared === doc.documentElement.lang;
    }
    /** 首次读取捕获可见原文；弹窗和自动翻译可以等待同一个结果。 */
    function entry(): Entry {
        if (cached && current(cached)) return cached;
        const next: Entry = {page: identity(), declared: doc.documentElement.lang, pending: Promise.resolve('')};
        cached = next;
        next.pending = (translated() ? Promise.resolve('') : detectDocumentLanguage(doc)).catch(() => '').then(language => {
            if (!current(next)) return '';
            next.language = language;
            return language;
        });
        return next;
    }
    /** 异步页面装入正文后允许重新读取未知结果。 */
    function retryUnknown() { if (cached?.language === '') cached = undefined; }
    return {
        entry, retryUnknown,
        /** 返回当前原文语言的异步结果。 */
        read() { retryUnknown(); return entry().pending; },
    };
}

/** 仅页面语言规则排除目标语和禁译语；既有全站和域名触发继续由网站规则负责。 */
export function matchesPageLanguage(language: string, config: {to: string; autoTranslateLanguages: readonly string[]; excludedLanguages: readonly string[]}): boolean {
    return Boolean(language) && !isLanguageCodeMatch(language, config.to)
        && !config.excludedLanguages.some(excluded => isLanguageCodeMatch(language, excluded))
        && config.autoTranslateLanguages.some(selected => isLanguageCodeMatch(language, selected));
}

/** 只在有语言偏好时观察 html 的 lang；无语言声明的异步页面限次重新取样。 */
export function createPageLanguageTrigger(doc: Document, identity: () => string, translated: () => boolean, refresh: () => void) {
    const reader = createPageLanguageReader(doc, identity, translated);
    let observer: MutationObserver | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let waiting: Promise<string> | undefined;
    let currentPage = '';
    let attempt = 0;
    const delays = [250, 1000, 3000];

    /** 取消尚未执行的取样，页面切换与挂起共用同一条回收路径。 */
    function resetRetry() {
        clearTimeout(timer);
        timer = undefined;
        attempt = 0;
    }
    return {
        read: reader.read,
        /** 关闭观察时同步释放计时器，恢复后按当前页面重新建立观察。 */
        stop() {
            observer?.disconnect();
            observer = undefined;
            waiting = undefined;
            resetRetry();
            reader.retryUnknown();
        },
        /** 获取当前证据；已知语言无需计时器，用户手动恢复也不会触发重新取样。 */
        current(): string {
            if (!observer) {
                observer = new MutationObserver(refresh);
                observer.observe(doc.documentElement, {attributes: true, attributeFilter: ['lang']});
            }
            if (currentPage !== identity()) {
                currentPage = identity();
                resetRetry();
            }
            const {language, pending} = reader.entry();
            if (language === undefined) {
                if (waiting !== pending) {
                    waiting = pending;
                    void pending.then(() => { if (waiting === pending && observer) refresh(); });
                }
                return '';
            }
            if (language) resetRetry();
            else if (timer === undefined && attempt < delays.length) {
                timer = setTimeout(() => {
                    timer = undefined;
                    reader.retryUnknown();
                    refresh();
                }, delays[attempt++]);
            }
            return language;
        },
    };
}

/** 将语言匹配和已启动会话绑定，路由变化时只撤回本规则启动的那一代全文翻译。 */
export function createLanguageAutoTranslation(doc: Document, href: () => string, ports: {
    source(): string; active(): boolean; session(): number | undefined; start(): number | undefined; restore(): void; refresh(): void;
}) {
    const trigger = createPageLanguageTrigger(doc, () => getAutoTranslationPageIdentity(href()), ports.active, ports.refresh);
    let ownedSession: number | undefined;
    let languageMatched = false;
    return {
        /** 显式源语言直接参与判断；自动检测时与弹窗共享当前文档结果。 */
        read() {
            const source = normalizeDetectedLanguageCode(ports.source());
            return source ? Promise.resolve(source) : trigger.read();
        },
        /** 总开关、站点禁用或页面退出时释放观察与会话引用。 */
        stop() {
            trigger.stop();
            ownedSession = undefined;
        },
        /** 全局和域名偏好优先；只有启用语言规则才需要检测原文。 */
        shouldTranslate(siteEnabled: boolean, config: Parameters<typeof matchesPageLanguage>[1]) {
            languageMatched = false;
            if (!siteEnabled && config.autoTranslateLanguages?.length) {
                const source = normalizeDetectedLanguageCode(ports.source());
                if (source) trigger.stop();
                languageMatched = matchesPageLanguage(source || trigger.current(), config);
            } else {
                trigger.stop();
            }
            if (!languageMatched && ownedSession !== undefined) {
                if (!siteEnabled && ports.session() === ownedSession) ports.restore();
                ownedSession = undefined;
            }
            return siteEnabled || languageMatched;
        },
        /** 沿用既有全文入口与展示配置，保存成功启动的会话标识。 */
        start() {
            const session = ports.start();
            ownedSession = languageMatched ? session : undefined;
        },
    };
}
