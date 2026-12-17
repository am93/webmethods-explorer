import { describe, expect, it } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import DependencyGraph from "./index";

describe("DependencyGraph (mock mode)", () => {
  it("mounts, loads fixtures and lays them out", async () => {
    render(<div style={{ width: 800, height: 600 }}><DependencyGraph selection={[]} onSelectNode={() => {}} mock /></div>);
    expect(screen.getByRole("toolbar")).toBeInTheDocument();
    await waitFor(() => expect(screen.getAllByTestId("node-package").length).toBe(4));
    expect(screen.getByLabelText("Graph legend")).toBeInTheDocument();
  });
});
