const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const KinBot = require('../src/bot');

const project = { name: '말자취' };
const link = 'https://kin.naver.com/qna/detail.naver?docId=321';
const question = { title: '신조어 질문', body: '이 말은 어디서 왔나요?\n예문도 궁금해요.' };

async function setup(t, keys) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'kin-keep-'));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const bot = new KinBot();
    bot.keepPath = path.join(dir, 'data', 'kept-questions.json');
    bot.page = { goto: async () => {}, evaluate: async () => question };
    t.mock.method(require('node:readline'), 'createInterface', () => ({
        question(message, done) {
            assert.match(message, /y\/n\/k/);
            assert.ok(keys.length > 0);
            done(keys.shift());
        },
        close() {}
    }));
    for (const method of ['generateAnswer', 'postAnswer', 'saveHistory']) {
        const mock = t.mock.method(bot, method, async () => {});
        t.after(() => assert.equal(mock.mock.callCount(), 0, method));
    }
    return bot;
}

test('k는 원문과 검색어를 한 파일에 누적하고 답변 생성이나 등록을 하지 않는다', async t => {
    const bot = await setup(t, ['x', 'k', ' K ']);
    await bot.loadKeptQuestions();
    const row = { ...question, link, date: '방금 전' };
    const pages = [[row], question];
    bot.page.evaluate = async () => pages.shift();
    await bot.searchAndProcess('신조어', project);
    bot.page.evaluate = async () => ({ title: '두 번째 질문', body: '다른 표현' });
    await bot.processQuestion(link.replace('321', '322'), project, '표현');

    const records = JSON.parse(await fs.readFile(bot.keepPath, 'utf8'));
    assert.deepEqual(records.map(record => record.docId), ['321', '322']);
    const { keptAt, ...first } = records[0];
    assert.ok(Number.isFinite(Date.parse(keptAt)));
    assert.deepEqual(first, {
        ...question, docId: '321', url: link, project: '말자취', searchKeyword: '신조어'
    });
    assert.equal(records[1].title, '두 번째 질문');
    assert.deepEqual(await fs.readdir(path.dirname(bot.keepPath)), ['kept-questions.json']);
    assert.equal(bot.answeredQuestions.size, 0);
});

test('재실행하거나 검색 링크가 달라져도 보관한 질문은 다시 묻거나 저장하지 않는다', async t => {
    const bot = await setup(t, ['k']);
    await bot.processQuestion(link, project, '신조어');
    const otherLink = link + '&query=other';
    const restored = new KinBot();
    restored.keepPath = bot.keepPath;
    await restored.loadKeptQuestions();
    restored.page = {
        goto: async () => {},
        evaluate: async () => [{ ...question, link: otherLink, date: '방금 전' }]
    };
    const processQuestion = t.mock.method(restored, 'processQuestion', async () => {});
    await restored.searchAndProcess('신조어', project);
    assert.equal(processQuestion.mock.callCount(), 0);
    await restored.keepQuestion({ ...question, link: otherLink, project, keyword: '표현' });
    assert.equal((await restored.loadKeptQuestions()).length, 1);
});

test('잘못된 보관 파일은 덮어쓰지 않고 실패한 질문도 처리한 것으로 표시하지 않는다', async t => {
    const bot = await setup(t, ['k']);
    await fs.mkdir(path.dirname(bot.keepPath));
    await fs.writeFile(bot.keepPath, '[{"title":"저장 중"');
    const log = t.mock.method(console, 'error', () => {});
    await bot.processQuestion(link, project, '신조어');
    assert.match(log.mock.calls[0].arguments[0], /질문 보관 실패/);
    assert.equal(await fs.readFile(bot.keepPath, 'utf8'), '[{"title":"저장 중"');
    assert.equal(bot.keptQuestionIds.size, 0);
    assert.equal(bot.answeredQuestions.size, 0);
});
