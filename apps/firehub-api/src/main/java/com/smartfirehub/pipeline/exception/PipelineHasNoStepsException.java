package com.smartfirehub.pipeline.exception;

/** 스텝이 하나도 없는 파이프라인을 실행하려 할 때 발생하는 예외 (409 Conflict 반환용, WD-1185) */
public class PipelineHasNoStepsException extends RuntimeException {
  public PipelineHasNoStepsException(String message) {
    super(message);
  }
}
