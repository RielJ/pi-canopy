import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { CountBadge } from "../count-badge";

describe("CountBadge", () => {
  it("renders nothing at zero", () => {
    expect(render(<CountBadge count={0} />).container).toBeEmptyDOMElement();
  });

  it("shows the count, and 99+ above 99", () => {
    expect(render(<CountBadge count={7} />).container).toHaveTextContent("7");
    expect(render(<CountBadge count={140} />).container).toHaveTextContent("99+");
  });
});
