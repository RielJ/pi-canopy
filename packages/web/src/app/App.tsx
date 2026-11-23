import { APP_NAME } from "@/app/app-name";

export function App() {
  return (
    <main className="flex min-h-dvh items-center justify-center bg-neutral-950 text-neutral-100">
      <h1 className="text-2xl font-semibold text-orange-500">{APP_NAME}</h1>
    </main>
  );
}
