import { render, screen, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { ReviewCard } from "../review-card";

it("lists the comments with their place and code", () => {
  render(
    <ReviewCard
      comments={[
        { path: "src/a.ts", side: "new", line: 3, endLine: 4, quote: "one\ntwo", text: "Merge." },
        { path: "src/b.ts", side: "old", line: 9, quote: "gone", text: "Why?", changedInTurn: 2 },
      ]}
    />,
  );
  const card = within(screen.getByRole("region", { name: "Your review: 2 comments on 2 files" }));
  const [first, second] = card.getAllByRole("listitem");
  expect(first).toHaveTextContent(/a\.ts:3-4.*one\s+two.*Merge\./);
  expect(second).toHaveTextContent(/b\.ts:9.*removed line.*changed in turn 2.*gone.*Why\?/);
});
