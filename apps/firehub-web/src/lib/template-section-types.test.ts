import { describe, expect, it } from 'vitest';

import { findJsonErrorOffset, getJsonErrorLine, getTemplateJsonParseError } from './template-section-types';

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
