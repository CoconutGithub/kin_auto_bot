const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const config = require('../config/settings');
const KinBot = require('../src/bot');
const { createMaljachwiRequest, loadArchive } = require('../src/maljachwi');

const [project] = config.projects;

function fixture(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'maljachwi-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    for (const [term, aliases] of [['내로남불', []], ['도사', []], ['밈', []], ['원영적 사고', ['럭키비키']]]) {
        const slug = term.replaceAll(' ', '-');
        const content = { term, aliases, definition: '테스트용 뜻풀이' };
        fs.writeFileSync(path.join(dir, slug + '.json'), JSON.stringify({ slug, content }));
    }
    return loadArchive(dir);
}

test('말자취는 띄어쓰기 없는 짧은 범용 키워드로만 검색한다', () => {
    assert.deepEqual(config.projects.map(p => p.name), ['말자취']);
    // 낱말 목록은 운영 중 바꿀 수 있으므로 특정 검색어를 필수로 두지 않는다.
    assert.ok(project.keywords.length > 0);
    assert.equal(new Set(project.keywords).size, project.keywords.length);
    for (const keyword of project.keywords) assert.match(keyword, /^\S{1,4}$/u);
    assert.ok(!project.keywords.some(word => ['밸런스 게임', '공부 타이머', 'BMI 계산'].includes(word)));
});

test('표현과 어순이 달라도 후보로 찾고 한 번의 검색에서 같은 질문을 반복하지 않는다', async t => {
    const bot = new KinBot();
    const questions = ['갓생 뜻이 뭐예요?', '이거무슨뜻인가요', '무슨 뜻인지 궁금한 신조어가 있어요', '신조어 추천'].map((title, i) => ({
        title, link: 'https://kin.naver.com/qna/detail.naver?docId=' + (i + 1), date: '방금 전'
    }));
    const queries = [];
    bot.page = {
        goto: async url => queries.push(new URL(url).searchParams.get('query')),
        evaluate: async () => questions
    };
    const handleQuestion = t.mock.method(bot, 'processQuestion', async () => {});
    const seen = new Set();
    await bot.searchAndProcess('뜻', project, seen);
    await bot.searchAndProcess('신조어', project, seen);
    assert.deepEqual(queries, ['뜻', '신조어']);
    assert.deepEqual(handleQuestion.mock.calls.map(call => call.arguments[0]), questions.map(q => q.link));
});

test('제목에 없어도 미리보기와 태그를 확인하고 키워드가 없는 결과는 건너뛴다', async t => {
    const bot = new KinBot();
    bot.page = {
        goto: async () => {},
        evaluate: async () => [
            { link: '11', title: '궁금합니다', preview: '이 신 조어 아시는 분?', date: '방금 전' },
            { link: '12', title: '알려주세요', tags: '#신조어', date: '방금 전' },
            { link: '13', title: '다른 질문', date: '방금 전' }
        ]
    };
    const handleQuestion = t.mock.method(bot, 'processQuestion', async () => {});
    await bot.searchAndProcess('신조어', project);
    assert.deepEqual(handleQuestion.mock.calls.map(call => call.arguments[0]), ['11', '12']);
});

test('외글자 표제어는 독립된 단어일 때만 연결한다', t => {
    const entries = fixture(t);
    const run = question => createMaljachwiRequest(question, project, entries)
        .readAnswer('{"answer":"뜻풀이입니다.","term":"밈"}').link;
    assert.equal(decodeURI(run('밈 뜻이 뭔가요?')), project.link + 'words/밈');
    assert.equal(run('밈코인 가격이 궁금해요'), project.link);
});

test('어절 사이를 잘못 연결한 후보는 제외하고 원고에 있는 주소만 사용한다', t => {
    const question = '제목: 내로남불도 사자성어인가요?\n내용: 무슨 뜻인지 궁금해요.';
    const { prompt, readAnswer } = createMaljachwiRequest(question, project, fixture(t));
    const { articles } = JSON.parse(prompt.contents[0].parts[0].text);
    assert.deepEqual(articles.map(a => a.term), ['내로남불']);
    const draft = readAnswer(JSON.stringify({ answer: '줄임말이에요. https://example.org', term: '내로남불' }));
    const result = new KinBot().formatAnswer(draft.text, draft.link);
    assert.match(result, /저희가 운영하는 말자취/);
    assert.equal(result.match(/https?:\/\//g).length, 1);
    assert.ok(decodeURI(result.trim()).endsWith(project.link + 'words/내로남불'));
});

test('별칭 또는 띄어쓰기 없는 표현은 원래 표제어의 글에 연결한다', t => {
    const entries = fixture(t);
    for (const expression of ['럭키비키', '원영적사고', '원영적 사고']) {
        const question = '제목: 이 말 무슨 뜻이에요?\n내용: ' + expression + '가 궁금합니다.';
        const { readAnswer } = createMaljachwiRequest(question, project, entries);
        const draft = readAnswer(JSON.stringify({ answer: '예문입니다.', term: '원영적 사고' }));
        assert.equal(decodeURI(draft.link), project.link + 'words/원영적-사고');
    }
});

test('후보에 없는 글은 홈으로 연결하고 주제와 무관한 답변은 만들지 않는다', () => {
    const { readAnswer } = createMaljachwiRequest('속담 추천해주세요', project, []);
    assert.equal(readAnswer('{"answer":"예문입니다.","term":"임의의 주소"}').link, project.link);
    assert.equal(readAnswer('{"answer":null,"term":""}'), null);
    assert.equal(readAnswer('{"answer":[],"term":""}'), null);
    assert.equal(readAnswer('{"answer":"","term":""}'), null);
    assert.equal(readAnswer('{"answer":"https://example.org","term":""}'), null);
});

test('대화체 답변의 문단과 인용을 보존하고 소개와 링크를 비워 둔 줄로 구분한다', t => {
    const { readAnswer } = createMaljachwiRequest('럭키비키가 무슨 뜻이에요?', project, fixture(t));
    const answer = [
        '이럴 때 뜻밖의 행운을 찾는 게 딱 원영적 사고예요 😊',
        '“오늘 비 와서 새 우산 바로 써 보겠다. 완전 럭키비키잖아!”',
        '기다리던 우산을 꺼내는 즐거움이 생긴 거죠.'
    ];
    const draft = readAnswer(JSON.stringify({ answer, term: '원영적 사고' }));
    const blocks = new KinBot().formatAnswer(draft.text, draft.link).trim().split('\n\n');
    assert.deepEqual(blocks.slice(0, 3), answer);
    assert.equal(blocks.length, 5);
    assert.match(blocks[3], /말자취/);
    assert.equal(blocks[4], draft.link);
});

test('한 덩어리로 생성된 긴 글도 문장을 자르지 않고 나눈다', () => {
    const { readAnswer } = createMaljachwiRequest('이런 속담이 있나요?', project, []);
    const line = '자주 만나서 함께 이야기를 나누다 보면 어느새 서로 닮은 모습을 발견할 때가 있잖아요.';
    const answer = [line, line, line, line].join(' ');
    const draft = readAnswer(JSON.stringify({ answer: [answer], term: '' }));
    const body = draft.text.split('\n\n').slice(0, -1);
    assert.ok(body.length > 1);
    assert.ok(body.every(block => block.endsWith('.')));
    assert.equal(body.join(' '), answer);
});

test('검색과 연속 질문 처리는 같은 탭을 유지하고 생성 및 등록 결정을 구분한다', async t => {
    const bot = new KinBot();
    const questions = [101, 102, 103].map(id => ({
        title: '뜻이 궁금합니다', date: '방금 전', link: `https://kin.naver.com/qna/detail.naver?docId=${id}`
    }));
    const visits = [];
    bot.browser = { newPage: t.mock.fn() };
    bot.page = {
        goto: async url => visits.push(url),
        evaluate: async () => visits.length === 1 ? questions : { title: '신조어', body: '무슨 뜻인가요?' },
        close: t.mock.fn(),
        bringToFront: t.mock.fn()
    };
    const choices = ['n', 'y', 'n'];
    t.mock.method(require('node:readline'), 'createInterface', () => ({
        question: (_, done) => done(choices.shift()), close() {}
    }));
    t.mock.method(bot, 'saveHistory', async () => {});
    t.mock.method(bot, 'generateAnswer', async () => '테스트 답변');
    const post = t.mock.method(bot, 'postAnswer', async () => false);
    await bot.searchAndProcess('뜻', project);
    assert.deepEqual(visits.slice(1), questions.map(q => q.link));
    assert.deepEqual([...bot.answeredQuestions], ['101', '103']);
    assert.equal(post.mock.callCount(), 1);
    assert.equal(post.mock.calls[0].arguments[0], bot.page);
    assert.equal(bot.browser.newPage.mock.callCount(), 0);
    assert.equal(bot.page.close.mock.callCount(), 0);
    assert.equal(bot.page.bringToFront.mock.callCount(), 0);
});

test('등록 취소 시 페이지 이탈 확인만 처리하고 임시 처리기를 해제한다', async t => {
    const page = new (require('node:events').EventEmitter)();
    const leave = t.mock.fn(async () => {});
    const confirm = t.mock.fn(async () => {});
    page.goto = async url => {
        assert.equal(url, 'about:blank');
        page.emit('dialog', { type: () => 'confirm', accept: confirm });
        page.emit('dialog', { type: () => 'beforeunload', accept: leave });
    };
    await new KinBot().discardDraft(page);
    assert.equal(leave.mock.callCount(), 1);
    assert.equal(confirm.mock.callCount(), 0);
    assert.equal(page.listenerCount('dialog'), 0);
});

test('주제에 맞지 않는 질문은 등록 단계로 보내지 않고 실행 중에만 제외한다', async t => {
    const bot = new KinBot();
    const link = 'https://kin.naver.com/qna/detail.naver?docId=123';
    const page = { goto: async () => {}, evaluate: async () => ({ title: '영어 번역', body: '이 말 무슨 뜻이에요?' }), close: t.mock.fn() };
    bot.page = page;
    bot.genAI = { getGenerativeModel: () => ({
        generateContent: async () => ({ response: { text: () => '{"answer":"","term":""}' } })
    }) };
    t.mock.method(require('node:readline'), 'createInterface', () => ({
        question: (_, done) => done('y'), close() {}
    }));
    const post = t.mock.method(bot, 'postAnswer', async () => false);
    const save = t.mock.method(bot, 'saveHistory', async () => {});
    await bot.processQuestion(link, project);
    assert.equal(post.mock.callCount(), 0);
    assert.equal(save.mock.callCount(), 0);
    assert.ok(bot.offTopicQuestions.has('123'));
    assert.equal(page.close.mock.callCount(), 0);
});
