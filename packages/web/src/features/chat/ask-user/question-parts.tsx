/** The pieces every state of the question card shares: the frame, the question text and header. */
import { Badge } from "@/components/ui/badge";
import type { AskUserQuestion as Question } from "@pi-canopy/shared/threads/ask-user";
import { MessageCircleQuestionIcon } from "lucide-react";
import type { ReactNode, Ref } from "react";

export function QuestionCard({
  labelId,
  open,
  title,
  aside,
  children,
}: {
  labelId: string;
  open: boolean;
  title: string;
  /** Controls at the right of the title row (the step counter and the view toggle). */
  aside?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section
      aria-labelledby={labelId}
      data-role="question"
      data-open={open || undefined}
      className="flex min-w-0 flex-col gap-1.5 rounded-lg border bg-muted/40 px-3.5 py-3 data-open:border-primary/50"
    >
      <div className="flex min-w-0 items-center justify-between gap-2">
        <p
          id={labelId}
          className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground"
        >
          <MessageCircleQuestionIcon aria-hidden className="size-3.5 shrink-0" />
          {title}
        </p>
        {aside}
      </div>
      {children}
    </section>
  );
}

export function QuestionText({
  children,
  ref,
}: {
  children: string;
  /** Lets the step view move focus to the question after Previous and Next. */
  ref?: Ref<HTMLParagraphElement>;
}) {
  return (
    <p
      ref={ref}
      tabIndex={ref === undefined ? undefined : -1}
      dir="auto"
      className="text-pretty whitespace-pre-wrap wrap-anywhere text-foreground outline-none"
    >
      {children}
    </p>
  );
}

export function QuestionHead({
  question,
  textRef,
}: {
  question: Question;
  textRef?: Ref<HTMLParagraphElement>;
}) {
  return (
    <div className="flex min-w-0 flex-col items-start gap-1.5">
      <Badge variant="secondary" className="max-w-full">
        <span className="truncate">{question.header}</span>
      </Badge>
      <QuestionText ref={textRef}>{question.question}</QuestionText>
    </div>
  );
}
