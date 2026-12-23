import { type LeaveAction, runConfirmedLeaveAction } from '../../lib/unsaved-changes-guard-registry';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '../ui/alert-dialog';
import { OnceAlertDialogAction } from '../ui/once-alert-dialog-action';

/**
 * AI 답변·업로드 중에 누른 로그아웃·워크스페이스 전환을 요청 전에 묻는 확인 창 (WD-1821).
 * action 이 있으면 열린다. 「취소」·Esc 는 닫기만 해 답변이 계속된다.
 * 이탈해도 서버의 AI 작업은 계속되므로(WD-57) 「중단된다」고 쓰지 않는다 — 멈춘 줄 알고 떠나지 않게.
 */
export function AILeaveDialog({ action, onClose }: { action: LeaveAction | null; onClose: () => void }) {
  const handleConfirm = () => {
    onClose();
    if (action) runConfirmedLeaveAction(action);
  };

  return (
    <AlertDialog open={action !== null} onOpenChange={(open) => { if (!open) onClose(); }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>AI 답변 진행 중</AlertDialogTitle>
          <AlertDialogDescription>
            AI 답변을 받거나 파일을 올리는 중입니다. 지금 이탈하면 이 화면에서 답변을 더 받을 수 없고, 올리던 파일은 전송되지 않을 수 있습니다. 이탈하시겠습니까?
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>취소</AlertDialogCancel>
          <OnceAlertDialogAction onClick={handleConfirm}>이탈</OnceAlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
