import { describe, expect, it } from 'vitest';

import { findJsonErrorOffset, findSectionsItemLine, findTopLevelKeys, getJsonErrorLine, getTemplateJsonParseError } from './template-section-types';

describe('getTemplateJsonParseError', () => {
  it('JSON 구문 오류가 발생한 3번째 줄과 수정 안내를 반환한다', () => {
    const json = '{\n  "sections": [],\n  "title" "보고서"\n}';

    expect(getTemplateJsonParseError(json)).toEqual({
      line: 3,
      message: 'JSON 형식이 올바르지 않습니다. 3번째 줄의 쉼표, 큰따옴표, 괄호를 확인하세요.',
    });
  });

  it('빈 입력에서 파서가 위치를 제공하지 않으면 1번째 줄을 반환한다', () => {
    expect(getTemplateJsonParseError('')).toEqual({
      line: 1,
      message: 'JSON 형식이 올바르지 않습니다. 1번째 줄의 쉼표, 큰따옴표, 괄호를 확인하세요.',
    });
  });

  it('파서가 인용한 입력 문구를 오류 위치로 해석하지 않는다', () => {
    expect(getTemplateJsonParseError('line 99 column 2')).toEqual({
      line: 1,
      message: 'JSON 형식이 올바르지 않습니다. 1번째 줄의 쉼표, 큰따옴표, 괄호를 확인하세요.',
    });
  });

  it('올바른 JSON에는 오류를 반환하지 않는다', () => {
    expect(getTemplateJsonParseError('{"sections":[]}')).toBeNull();
  });
});

// WD-1573 리뷰 후속 — sections 가 조용히 지워지는 모양과 객체 아님 줄 번호
describe('getTemplateJsonParseError — sections 모양 (WD-1573 리뷰 후속)', () => {
  it('배열이 아닌 sections 는 그 줄을 가리켜 막는다', () => {
    expect(getTemplateJsonParseError('{\n  "sections": {"key": "a"}\n}')).toEqual({
      line: 2,
      message: '2번째 줄의 "sections" 는 배열([...])이어야 합니다.',
    });
    expect(getTemplateJsonParseError('{"sections":null}')?.message).toBe('1번째 줄의 "sections" 는 배열([...])이어야 합니다.');
  });

  it('sections 가 두 번 나오면 두 번째 자리를 가리켜 막는다', () => {
    expect(getTemplateJsonParseError('{\n  "sections": [{"key": "a"}],\n  "sections": []\n}')).toEqual({
      line: 3,
      message: '3번째 줄에 "sections" 가 한 번 더 있습니다. sections 는 하나만 둘 수 있습니다.',
    });
  });

  it('객체가 아닌 최상위는 값이 시작하는 줄을 가리킨다', () => {
    expect(getTemplateJsonParseError('\n\n[]')).toEqual({ line: 3, message: '최상위는 { "sections": [...] } 객체여야 합니다.' });
  });
});

// WD-1540 리뷰 후속 — 런타임마다 다른 오류 메시지를 고정 문자열로 넣어, 설치된 Node 버전과 상관없이 모든 분기를 본다.
describe('getJsonErrorLine', () => {
  const json = '{\n  "a": 1,\n  "b": abc\n}';

  it('V8 의 (line N column M) 꼬리를 읽는다', () => {
    expect(getJsonErrorLine(json, "Expected ',' or '}' after property value in JSON at position 8 (line 2 column 7)")).toBe(2);
  });

  it('V8 의 position N 만 있으면 위치를 줄로 바꾼다 — CRLF·CR 도 줄바꿈으로 센다', () => {
    expect(getJsonErrorLine('{\r\n"a": 1,\r"b": x}', 'Unexpected token x in JSON at position 16')).toBe(3);
  });

  it('Firefox 의 line N column M of the JSON data 를 읽는다', () => {
    expect(getJsonErrorLine(json, 'JSON.parse: unexpected character at line 3 column 8 of the JSON data')).toBe(3);
  });

  it('위치가 없는 메시지(최신 V8 Unexpected token·Safari)면 직접 훑어 오류 줄을 찾는다', () => {
    expect(getJsonErrorLine(json, 'Unexpected token \'a\', "{ "a": 1, "b": abc }" is not valid JSON')).toBe(3);
    expect(getJsonErrorLine(json, 'JSON Parse error: Unexpected identifier "abc"')).toBe(3);
  });

  it('인용된 입력 안의 position 문구는 위치로 읽지 않는다', () => {
    expect(getJsonErrorLine('{\n"position 5": x}', 'Unexpected token \'x\', "{"position 5": x}" is not valid JSON')).toBe(2);
  });
});

describe('findJsonErrorOffset', () => {
  it('올바른 JSON 은 null 이다', () => {
    expect(findJsonErrorOffset('{"a":[1,-2.5e3,true,null,"x\\n\\u00e9"],"b":{}}')).toBeNull();
  });

  it('따옴표 없는 값·작은따옴표·끝 쉼표의 자리를 찾는다', () => {
    expect(findJsonErrorOffset('{"a": abc}')).toBe(6);
    expect(findJsonErrorOffset("{\"a\": 'x'}")).toBe(6);
    expect(findJsonErrorOffset('{"a": 1,}')).toBe(8);
  });

  it('닫는 괄호가 빠지면 입력 끝, 빈 입력은 0 이다', () => {
    const unclosed = '{\n  "a": [1,\n  2\n';
    expect(findJsonErrorOffset(unclosed)).toBe(unclosed.length);
    expect(findJsonErrorOffset('')).toBe(0);
  });

  it('재귀 한도를 넘는 깊은 중첩도 던지지 않고 위치 모름(null)으로 본다', () => {
    expect(() => findJsonErrorOffset('['.repeat(200_000))).not.toThrow();
  });

  it('값 뒤에 남은 글자를 오류로 본다', () => {
    expect(findJsonErrorOffset('{} x')).toBe(3);
  });
});

describe('getTemplateJsonParseError — 저장되지 않는 최상위 키 (WD-1573)', () => {
  const unsaved = (line: number, key: string) => ({
    line,
    message: `${line}번째 줄의 "${key}" 는 저장되지 않는 키입니다. 최상위에는 sections 만 둘 수 있습니다.`,
  });
  const notObject = { line: 1, message: '최상위는 { "sections": [...] } 객체여야 합니다.' };

  it('sections 밖 최상위 키를 알린다', () => {
    expect(getTemplateJsonParseError('{"sections":[],"output_format":"html"}')).toEqual(unsaved(1, 'output_format'));
  });

  it('여러 줄 JSON 에서 그 키의 줄 번호를 알린다', () => {
    expect(getTemplateJsonParseError('{\n  "sections": [],\n  "style": "x"\n}')).toEqual(unsaved(3, 'style'));
  });

  it('모르는 키가 둘이면 문서 순서 첫 키를 알린다', () => {
    expect(getTemplateJsonParseError('{\n  "a": 1,\n  "sections": [],\n  "b": 2\n}')).toEqual(unsaved(2, 'a'));
  });

  it('이스케이프된 키 이름은 풀어 쓴 이름으로 알린다', () => {
    expect(getTemplateJsonParseError('{"out\\u0070ut":1}')).toEqual(unsaved(1, 'output'));
  });

  it('값 안 중첩 객체의 같은 이름 키나 sections 없는 객체는 막지 않는다', () => {
    expect(getTemplateJsonParseError('{"sections":[{"key":"a","type":"text","style":"x"}]}')).toBeNull();
    expect(getTemplateJsonParseError('{}')).toBeNull();
    expect(getTemplateJsonParseError('{"sections":[]}')).toBeNull();
  });

  it('최상위가 객체가 아니면 객체 아님 문구를 알린다', () => {
    for (const json of ['[]', '"abc"', 'null', '3']) {
      expect(getTemplateJsonParseError(json)).toEqual(notObject);
    }
  });

  it('findTopLevelKeys 는 최상위 키만 문서 순서로 돌려준다', () => {
    expect(findTopLevelKeys('{"a":{"b":1},"c":[{"d":"x,\\"e\\":"}]}').map((k) => k.key)).toEqual(['a', 'c']);
  });
});

describe('findSectionsItemLine (WD-1638 리뷰 후속)', () => {
  const doc = [
    '{',
    '  "sections": [',
    '    {"key":"a","children":[{"key":"b"}, 1],"label":"[x, y]"},',
    '    "문자열 , [ 항목",',
    '',
    '    null',
    '  ]',
    '}',
  ].join('\n');

  it('항목이 시작하는 줄을 돌려준다 — 중첩·문자열 안의 쉼표·괄호는 항목 경계로 보지 않는다', () => {
    expect(findSectionsItemLine(doc, 0)).toBe(3);
    expect(findSectionsItemLine(doc, 1)).toBe(4);
    expect(findSectionsItemLine(doc, 2)).toBe(6);
  });

  it('범위 밖 index 는 sections 키의 줄로 돌아간다', () => {
    expect(findSectionsItemLine(doc, 5)).toBe(2);
  });

  it('sections 키 앞의 다른 배열·CRLF 줄바꿈도 바르게 센다', () => {
    expect(findSectionsItemLine('{"x":[1],\r\n"sections":[\r\n1]}', 0)).toBe(3);
  });
});
