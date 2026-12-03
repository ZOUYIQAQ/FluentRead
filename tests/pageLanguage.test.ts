import {parseHTML} from 'linkedom';
import {afterEach, describe, expect, it, vi} from 'vitest';
import {createLanguageAutoTranslation, createPageLanguageReader, createPageLanguageTrigger, matchesPageLanguage} from '@/src/app/content/pageLanguage';
import {detectBodyLanguage, detectDocumentLanguage} from '@/src/app/content/pageLanguageDetection';
import {detectBrowserLanguage} from '@/src/platform/browser/languageDetection';
import {normalizeConfig} from '@/src/core/config/model';

vi.mock('@/src/platform/browser/languageDetection', () => ({detectBrowserLanguage: vi.fn()}));
const english = 'Readers can use these settings to translate the articles they read every morning.';
const chinese = '我们今天在图书馆里阅读了有关城市发展的报道。';
/** 创建独立页面，保留真实 DOM、路由和翻译状态。 */
function fixture(body = english, lang = 'en') {
    const {document} = parseHTML('<html lang="'+lang+'"><body>'+body+'</body></html>');
    const state = {page:'/first', translated:false};
    const reader = createPageLanguageReader(document, () => state.page, () => state.translated);
    return {document, state, reader};
}
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.resetAllMocks(); });

describe('整页原文语言判定', () => {
    it('正文与网页声明冲突时按正文，未知正文保留原文；保留高权重声明', async () => {
        for (const [body, html, expected] of [[english,'zh-CN','en'],[chinese,'en','zh-Hans'],['123','en',''],['','ja',''],[english,'fi-FI','fi']])
            expect(await fixture(body,html).reader.read()).toBe(expected);
        const {document} = fixture(english, 'fi');
        Object.defineProperty(document, 'location', {value: new URL('https://www.pixiv.net/')});
        expect(await detectDocumentLanguage(document)).toBe('en');
    });
    it('从整个可见正文识别并清理地址，元数据和隐藏 DOM 不应覆盖渲染文本', async () => {
        const {document,reader} = fixture('<i></i>'.repeat(200)+chinese,'');
        Object.defineProperty(document.body, 'innerText', {get: () => '[Readers](https://example.test/a(b)) '+english+' https://example.test/path'});
        document.head.innerHTML = '<meta property="og:locale" content="fr-FR">';
        expect(await reader.read()).toBe('en');
        expect(await detectBodyLanguage('<https://example.org> mailto:hello@example.org www.example.org')).toBe('');
    });
    it('使用浏览器首候选、短文本投票与中日韩字符证据；浏览器未知不硬猜', async () => {
        const port = vi.mocked(detectBrowserLanguage);
        port.mockResolvedValue({isReliable:false,languages:[{language:'fr',percentage:56}]});
        expect(await detectBodyLanguage('Un exemple assez long pour vérifier les résultats.')).toBe('fr');
        expect(await detectBodyLanguage('Bonjour')).toBe('');
        expect(await detectBodyLanguage(chinese)).toBe('');
        port.mockResolvedValue({languages:[{language:'zh'}]});
        expect(await detectBodyLanguage('這裏是用來測試語言偵測與設定的圖書館。')).toBe('zh-Hant');
        expect(await detectBodyLanguage(english)).toBe('');
        for (const [lang, sample] of [['ja','新しい本を読んでいます。'],['ko','오늘 도서관에서 책을 읽었습니다.']]) {
            port.mockResolvedValue({languages:[{language:lang}]});
            expect(await detectBodyLanguage(sample!)).toBe(lang);
        }
        port.mockResolvedValue({languages:[]});
        expect(await detectBodyLanguage(english)).toBe('');
    });
    it('缓存原文并合并并发查询，导航后丢弃上一个文档的迟到结果', async () => {
        const {reader,state,document} = fixture();
        let finish!: (value: unknown) => void;
        vi.mocked(detectBrowserLanguage).mockImplementationOnce(() => new Promise(resolve => {finish=resolve;}));
        const first = reader.read();
        expect(reader.read()).toBe(first);
        await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
        state.page='/second';
        document.body.textContent=chinese;
        expect(await reader.read()).toBe('zh-Hans');
        finish({languages:[{language:'en'}]});
        expect(await first).toBe('');
        state.translated=true;
        document.body.textContent=english;
        expect(await reader.read()).toBe('zh-Hans');
        state.page='/third';
        expect(await reader.read()).toBe('');
    });
    it('空壳页面延迟显示正文后重试，稳定页面的交互不重新取样', async () => {
        vi.useFakeTimers();
        const {document,state}=fixture('');
        vi.stubGlobal('MutationObserver',document.defaultView!.MutationObserver);
        const refresh=vi.fn(() => trigger.current());
        const trigger=createPageLanguageTrigger(document,()=>state.page,()=>false,refresh);
        expect(trigger.current()).toBe('');
        await vi.advanceTimersByTimeAsync(10);
        document.body.append(english);
        await vi.advanceTimersByTimeAsync(300);
        expect(trigger.current()).toBe('en');
        const count=refresh.mock.calls.length;
        document.body.setAttribute('title','hover');
        await vi.runAllTimersAsync();
        expect(refresh).toHaveBeenCalledTimes(count);
        trigger.stop();
    });
    it('目标和排除语言、旧配置及区域标签匹配沿用现有约定', () => {
        expect(normalizeConfig({}).autoTranslateLanguages).toEqual([]);
        const config=normalizeConfig({to:'zh-Hans',autoTranslateLanguages:['en-US','zh-Hans','en','fr','invalid-test'],excludedLanguages:['fr']});
        expect(config.autoTranslateLanguages).toEqual(['zh-Hans','en','fr']);
        for (const [lang,expected] of [['en-GB',true],['de',false],['fr',false],['zh-CN',false],['',false]] as const)
            expect(matchesPageLanguage(lang,config)).toBe(expected);
    });
    it('语言规则只回收自己的会话，手动翻译和网站接管独立', async () => {
        const {document}=fixture();
        vi.stubGlobal('MutationObserver', document.defaultView!.MutationObserver);
        const ports={source:vi.fn(()=>'auto'),active:()=>false,session:vi.fn(()=>3),start:vi.fn(()=>3),restore:vi.fn(),refresh:vi.fn()};
        const trigger=createLanguageAutoTranslation(document,()=>'https://example.com/read',ports);
        const config={autoTranslateLanguages:['en'],excludedLanguages:[],to:'zh-Hans'};
        await trigger.read();
        expect(trigger.shouldTranslate(false,config)).toBe(true);
        trigger.start();
        expect(trigger.shouldTranslate(true,config)).toBe(true);
        trigger.start();
        expect(ports.restore).not.toHaveBeenCalled();
        expect(trigger.shouldTranslate(false,config)).toBe(true);
        trigger.start();
        expect(trigger.shouldTranslate(false,{...config,autoTranslateLanguages:[]})).toBe(false);
        expect(ports.restore).toHaveBeenCalledOnce();
        expect(trigger.shouldTranslate(false,config)).toBe(true);
        trigger.start();
        ports.session.mockReturnValue(4);
        expect(trigger.shouldTranslate(false,{...config,autoTranslateLanguages:[]})).toBe(false);
        expect(ports.restore).toHaveBeenCalledOnce();
        ports.source.mockReturnValue('ja');
        expect(await trigger.read()).toBe('ja');
        expect(trigger.shouldTranslate(false,config)).toBe(false);
        trigger.stop();
    });
});

describe('浏览器能力及读者生命周期', () => {
    it('已就绪的本地模型使用首选结果、信心阈值和中文文字证据', async () => {
        vi.resetModules();
        const detect=vi.fn(), create=vi.fn(async()=>({detect}));
        vi.stubGlobal('LanguageDetector',{availability:async()=>'available',create});
        const {detectBodyLanguage: read}=await import('@/src/app/content/pageLanguageDetection');
        detect.mockResolvedValueOnce([{detectedLanguage:'fr',confidence:.8}]);
        expect(await read('Salut')).toBe('fr');
        detect.mockResolvedValueOnce([{detectedLanguage:'zh',confidence:.8}]);
        expect(await read(chinese)).toBe('zh-Hans');
        detect.mockResolvedValueOnce([{detectedLanguage:'en',confidence:.2}]);
        expect(await read(english)).toBe('');
        detect.mockResolvedValueOnce([]);
        expect(await read(english)).toBe('');
        expect(create).toHaveBeenCalledOnce();
    });
    it('模型需要下载时复用扩展检测；扩展拒绝或超时可结束', async () => {
        vi.resetModules();
        const create=vi.fn();
        vi.stubGlobal('LanguageDetector',{availability:async()=>'downloadable',create});
        const {detectBodyLanguage:read}=await import('@/src/app/content/pageLanguageDetection');
        vi.mocked(detectBrowserLanguage).mockRejectedValueOnce(Error('本地检测失败'));
        expect(await read(english)).toBe('');
        vi.useFakeTimers();
        vi.mocked(detectBrowserLanguage).mockImplementationOnce(()=>new Promise(()=>{}));
        const pending=read(english);
        await vi.advanceTimersByTimeAsync(1550);
        expect(await pending).toBe('');
        expect(create).not.toHaveBeenCalled();
    });
    it('混合长文本保留后半部分的文字证据并分批处理', async () => {
        vi.mocked(detectBrowserLanguage).mockResolvedValue({languages:[{language:'en'}]});
        expect(await detectBodyLanguage('a'.repeat(40000)+'汉')).toBe('en');
        expect(await detectBodyLanguage('汉'.repeat(35000)+'abc')).toBe('');
    });
    it('油猴和 Safari 在普通语言声明平票时按原宿主规则取值', async () => {
        try {
            for (const platform of ['userscript','safari']) {
                vi.stubEnv('BROWSER',platform);
                expect(await fixture(english,'de').reader.read()).toBe('de');
                expect(await fixture(english,'zh-CN').reader.read()).toBe('en');
            }
        } finally { vi.unstubAllEnvs(); }
    });
    it('正文读取失败恢复为未知，弹窗下次打开可重试', async () => {
        const {reader,document}=fixture();
        Object.defineProperty(document.body,'innerText',{configurable:true,get(){throw Error('页面正在切换')}});
        expect(await reader.read()).toBe('');
        Object.defineProperty(document.body,'innerText',{value:english});
        expect(await reader.read()).toBe('en');
    });
    it('等待中的重复调用合并；关闭观察后迟到结果不激活；持续未知只限次重读', async () => {
        vi.useFakeTimers();
        const {document}=fixture('');
        vi.stubGlobal('MutationObserver',document.defaultView!.MutationObserver);
        const refresh=vi.fn(()=>trigger.current());
        const trigger=createPageLanguageTrigger(document,()=>'one',()=>false,refresh);
        trigger.current();
        trigger.current();
        trigger.stop();
        await vi.runAllTimersAsync();
        expect(refresh).not.toHaveBeenCalled();
        trigger.current();
        await vi.runAllTimersAsync();
        const count=refresh.mock.calls.length;
        expect(count).toBeGreaterThan(2);
        trigger.current();
        await vi.runAllTimersAsync();
        expect(refresh.mock.calls.length).toBe(count);
        trigger.stop();
    });
});
