package com.smartfirehub.ontology.tablesync.dto;

import java.util.List;

/**
 * 채팅 투영이 얻은 임대(WD-1833) — 심장박동·끝내기에 token 을 그대로 넘긴다. {@code graphOntologyIds} 는 이 데이터셋이 연결됐던
 * 온톨로지(지금 것 포함, WD-1880).
 */
public record GraphSyncLeaseResponse(String token, List<Long> graphOntologyIds) {}
