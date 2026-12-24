package com.smartfirehub.ontology.tablesync.dto;

/** 채팅 투영이 얻은 임대(WD-1833) — 심장박동·끝내기에 token 을 그대로 넘긴다. */
public record GraphSyncLeaseResponse(String token) {}
