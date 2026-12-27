import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StrictMode, useState } from "react";
import { expect, it, vi } from "vitest";
import { Hideable } from "../hideable";

function Menu() {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger>Actions</DropdownMenuTrigger>
      <DropdownMenuContent>
        <DropdownMenuItem>Rename</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function OpenSheet({ onOpenChange }: { onOpenChange: (open: boolean) => void }) {
  const [open, setOpen] = useState(true);
  const change = (next: boolean) => {
    onOpenChange(next);
    setOpen(next);
  };
  return (
    <Sheet open={open} onOpenChange={change}>
      <SheetContent aria-describedby={undefined}>
        <SheetTitle>Outline</SheetTitle>
      </SheetContent>
    </Sheet>
  );
}

it("closes a menu that keeps its own state, and lets it open again", async () => {
  const user = userEvent.setup();
  const page = (isShown: boolean) => (
    <StrictMode>
      <Hideable isShown={isShown}>
        <Menu />
      </Hideable>
    </StrictMode>
  );
  const { rerender } = render(page(true));
  await user.click(screen.getByRole("button", { name: "Actions" }));
  expect(screen.getByRole("menu")).toBeVisible();

  rerender(page(false));
  rerender(page(true));
  expect(document.querySelector("[role=menu]")).toBeNull();
  expect(document.body.style.pointerEvents).not.toBe("none");
  await user.click(screen.getByRole("button", { name: "Actions" }));
  expect(screen.getByRole("menu")).toBeVisible();
});

it("closes a sheet its parent controls, once, and only when it hides", () => {
  const onOpenChange = vi.fn<(open: boolean) => void>();
  const page = (isShown: boolean) => (
    <StrictMode>
      <Hideable isShown={isShown}>
        <OpenSheet onOpenChange={onOpenChange} />
      </Hideable>
    </StrictMode>
  );
  const { rerender } = render(page(true));
  expect(screen.getByRole("dialog")).toBeVisible();
  expect(onOpenChange).not.toHaveBeenCalled();

  rerender(page(false));
  rerender(page(true));
  expect(document.querySelector("[role=dialog]")).toBeNull();
  expect(onOpenChange.mock.calls).toEqual([[false]]);
});

it("does not report a close when an open sheet unmounts", () => {
  const onOpenChange = vi.fn<(open: boolean) => void>();
  const { unmount } = render(
    <Hideable isShown>
      <OpenSheet onOpenChange={onOpenChange} />
    </Hideable>,
  );
  unmount();
  expect(onOpenChange).not.toHaveBeenCalled();
});

it("closes a menu when the page around its chat hides with it", async () => {
  const user = userEvent.setup();
  const page = (isShown: boolean) => (
    <Hideable isShown={isShown}>
      <Hideable isShown={isShown}>
        <Menu />
      </Hideable>
    </Hideable>
  );
  const { rerender } = render(page(true));
  await user.click(screen.getByRole("button", { name: "Actions" }));
  expect(screen.getByRole("menu")).toBeVisible();

  rerender(page(false));
  rerender(page(true));
  expect(document.querySelector("[role=menu]")).toBeNull();
  expect(document.body.style.pointerEvents).not.toBe("none");
});
