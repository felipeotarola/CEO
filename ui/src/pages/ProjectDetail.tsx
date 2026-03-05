import { useEffect, useMemo, useState, useRef } from "react";
import { useParams, useNavigate, useLocation, Navigate } from "@/lib/router";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { PROJECT_COLORS, isUuidLike } from "@paperclipai/shared";
import { projectsApi } from "../api/projects";
import { issuesApi } from "../api/issues";
import { agentsApi } from "../api/agents";
import { heartbeatsApi } from "../api/heartbeats";
import { assetsApi } from "../api/assets";
import { usePanel } from "../context/PanelContext";
import { useCompany } from "../context/CompanyContext";
import { useBreadcrumbs } from "../context/BreadcrumbContext";
import { queryKeys } from "../lib/queryKeys";
import { ProjectProperties } from "../components/ProjectProperties";
import { InlineEditor } from "../components/InlineEditor";
import { StatusBadge } from "../components/StatusBadge";
import { IssuesList } from "../components/IssuesList";
import { PageSkeleton } from "../components/PageSkeleton";
import { Button } from "@/components/ui/button";
import { MarkdownEditor } from "../components/MarkdownEditor";
import { MarkdownBody } from "../components/MarkdownBody";
import { projectRouteRef } from "../lib/utils";

/* ── Top-level tab types ── */

type ProjectTab = "overview" | "list" | "presentation";

function resolveProjectTab(pathname: string, projectId: string): ProjectTab | null {
  const segments = pathname.split("/").filter(Boolean);
  const projectsIdx = segments.indexOf("projects");
  if (projectsIdx === -1 || segments[projectsIdx + 1] !== projectId) return null;
  const tab = segments[projectsIdx + 2];
  if (tab === "overview") return "overview";
  if (tab === "issues") return "list";
  if (tab === "presentation") return "presentation";
  return null;
}

/* ── Overview tab content ── */

function OverviewContent({
  project,
  onUpdate,
  imageUploadHandler,
}: {
  project: { description: string | null; status: string; targetDate: string | null };
  onUpdate: (data: Record<string, unknown>) => void;
  imageUploadHandler?: (file: File) => Promise<string>;
}) {
  return (
    <div className="space-y-6">
      <InlineEditor
        value={project.description ?? ""}
        onSave={(description) => onUpdate({ description })}
        as="p"
        className="text-sm text-muted-foreground"
        placeholder="Add a description..."
        multiline
        imageUploadHandler={imageUploadHandler}
      />

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
        <div>
          <span className="text-muted-foreground">Status</span>
          <div className="mt-1">
            <StatusBadge status={project.status} />
          </div>
        </div>
        {project.targetDate && (
          <div>
            <span className="text-muted-foreground">Target Date</span>
            <p>{project.targetDate}</p>
          </div>
        )}
      </div>
    </div>
  );
}

/* ── Color picker popover ── */

function ColorPicker({
  currentColor,
  onSelect,
}: {
  currentColor: string;
  onSelect: (color: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    function handleClick(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    document.addEventListener("mousedown", handleClick);
    return () => document.removeEventListener("mousedown", handleClick);
  }, [open]);

  return (
    <div className="relative" ref={ref}>
      <button
        onClick={() => setOpen(!open)}
        className="shrink-0 h-5 w-5 rounded-md cursor-pointer hover:ring-2 hover:ring-foreground/20 transition-[box-shadow]"
        style={{ backgroundColor: currentColor }}
        aria-label="Change project color"
      />
      {open && (
        <div className="absolute top-full left-0 mt-2 p-2 bg-popover border border-border rounded-lg shadow-lg z-50 w-max">
          <div className="grid grid-cols-5 gap-1.5">
            {PROJECT_COLORS.map((color) => (
              <button
                key={color}
                onClick={() => {
                  onSelect(color);
                  setOpen(false);
                }}
                className={`h-6 w-6 rounded-md cursor-pointer transition-[transform,box-shadow] duration-150 hover:scale-110 ${
                  color === currentColor
                    ? "ring-2 ring-foreground ring-offset-1 ring-offset-background"
                    : "hover:ring-2 hover:ring-foreground/30"
                }`}
                style={{ backgroundColor: color }}
                aria-label={`Select color ${color}`}
              />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/* ── List (issues) tab content ── */

function ProjectIssuesList({ projectId, companyId }: { projectId: string; companyId: string }) {
  const queryClient = useQueryClient();

  const { data: agents } = useQuery({
    queryKey: queryKeys.agents.list(companyId),
    queryFn: () => agentsApi.list(companyId),
    enabled: !!companyId,
  });

  const { data: liveRuns } = useQuery({
    queryKey: queryKeys.liveRuns(companyId),
    queryFn: () => heartbeatsApi.liveRunsForCompany(companyId),
    enabled: !!companyId,
    refetchInterval: 5000,
  });

  const liveIssueIds = useMemo(() => {
    const ids = new Set<string>();
    for (const run of liveRuns ?? []) {
      if (run.issueId) ids.add(run.issueId);
    }
    return ids;
  }, [liveRuns]);

  const { data: issues, isLoading, error } = useQuery({
    queryKey: queryKeys.issues.listByProject(companyId, projectId),
    queryFn: () => issuesApi.list(companyId, { projectId }),
    enabled: !!companyId,
  });

  const updateIssue = useMutation({
    mutationFn: ({ id, data }: { id: string; data: Record<string, unknown> }) =>
      issuesApi.update(id, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.issues.listByProject(companyId, projectId) });
      queryClient.invalidateQueries({ queryKey: queryKeys.issues.list(companyId) });
    },
  });

  return (
    <IssuesList
      issues={issues ?? []}
      isLoading={isLoading}
      error={error as Error | null}
      agents={agents}
      liveIssueIds={liveIssueIds}
      projectId={projectId}
      viewStateKey={`paperclip:project-view:${projectId}`}
      onUpdateIssue={(id, data) => updateIssue.mutate({ id, data })}
    />
  );
}

function splitPresentationSlides(markdown: string): string[] {
  const normalized = markdown
    .replace(/\r\n?/g, "\n")
    .replace(/[\u2028\u2029]/g, "\n");
  const lines = normalized.split("\n");
  const slides: string[] = [];
  let buffer: string[] = [];

  for (const line of lines) {
    const normalizedLine = line.replace(/[\u200B-\u200D\uFEFF]/g, "").trim();
    if (/^(?:-{3,}|\*{3,}|_{3,})$/.test(normalizedLine)) {
      const slide = buffer.join("\n").trim();
      if (slide.length > 0) slides.push(slide);
      buffer = [];
      continue;
    }
    buffer.push(line);
  }

  const trailing = buffer.join("\n").trim();
  if (trailing.length > 0) slides.push(trailing);

  // Fallback: some editors normalize content to "Slide 1 --- Slide 2" on one line.
  if (slides.length <= 1) {
    const inlineSplit = normalized
      .split(/\s+(?:-{3,}|\*{3,}|_{3,})\s+/g)
      .map((slide) => slide.trim())
      .filter((slide) => slide.length > 0);
    if (inlineSplit.length > 1) return inlineSplit;
  }

  return slides.length > 0 ? slides : [""];
}

const PRESENTATION_DECK_PREFIX = "<!-- paperclip-presentation:v1 -->";

function parsePresentationDeck(description: string | null): string[] {
  const raw = (description ?? "").trim();
  if (!raw) return [""];

  if (raw.startsWith(PRESENTATION_DECK_PREFIX)) {
    const payload = raw.slice(PRESENTATION_DECK_PREFIX.length).trim();
    try {
      const parsed = JSON.parse(payload) as { slides?: unknown };
      if (Array.isArray(parsed.slides)) {
        const slides = parsed.slides
          .map((slide) => (typeof slide === "string" ? slide : ""))
          .filter((slide, idx, arr) => idx < arr.length);
        return slides.length > 0 ? slides : [""];
      }
    } catch {
      // Fall back to legacy parsing below.
    }
  }

  return splitPresentationSlides(description ?? "");
}

function serializePresentationDeck(slides: string[]): string {
  const normalizedSlides = slides.length > 0 ? slides : [""];
  return `${PRESENTATION_DECK_PREFIX}\n${JSON.stringify({ version: 1, slides: normalizedSlides }, null, 2)}`;
}

function slideLabel(markdown: string, index: number): string {
  const firstLine = markdown
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  return firstLine ? `#${index + 1} ${firstLine.slice(0, 28)}` : `Slide ${index + 1}`;
}

function PresentationContent({
  description,
  onSave,
  imageUploadHandler,
}: {
  description: string | null;
  onSave: (description: string) => void;
  imageUploadHandler?: (file: File) => Promise<string>;
}) {
  const [slides, setSlides] = useState<string[]>(() => parsePresentationDeck(description));
  const [savedSerialized, setSavedSerialized] = useState<string>(() =>
    serializePresentationDeck(parsePresentationDeck(description)),
  );
  const [mode, setMode] = useState<"edit" | "present">("edit");
  const [slideIndex, setSlideIndex] = useState(0);
  const [draggingIndex, setDraggingIndex] = useState<number | null>(null);
  const [dragOverIndex, setDragOverIndex] = useState<number | null>(null);

  useEffect(() => {
    const parsedSlides = parsePresentationDeck(description);
    setSlides(parsedSlides);
    setSavedSerialized(serializePresentationDeck(parsedSlides));
    setSlideIndex((current) => Math.min(current, parsedSlides.length - 1));
  }, [description]);

  const serializedDraft = useMemo(() => serializePresentationDeck(slides), [slides]);
  const isDirty = serializedDraft !== savedSerialized;
  const currentSlide = slides[slideIndex] ?? "";
  const addSlideAfterCurrent = () => {
    setSlides((current) => {
      const insertAt = Math.min(slideIndex + 1, current.length);
      return [...current.slice(0, insertAt), "", ...current.slice(insertAt)];
    });
    setSlideIndex((current) => current + 1);
  };

  const duplicateCurrentSlide = () => {
    setSlides((current) => {
      const insertAt = Math.min(slideIndex + 1, current.length);
      return [...current.slice(0, insertAt), currentSlide, ...current.slice(insertAt)];
    });
    setSlideIndex((current) => current + 1);
  };

  const reorderSlide = (from: number, to: number) => {
    if (from === to || from < 0 || to < 0 || from >= slides.length || to >= slides.length) return;
    setSlides((current) => {
      const next = [...current];
      const [moved] = next.splice(from, 1);
      next.splice(to, 0, moved);
      return next;
    });
    setSlideIndex((current) => {
      if (current === from) return to;
      if (from < current && current <= to) return current - 1;
      if (to <= current && current < from) return current + 1;
      return current;
    });
  };

  useEffect(() => {
    setSlideIndex((current) => Math.min(current, slides.length - 1));
  }, [slides.length]);

  useEffect(() => {
    if (mode !== "present") return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "ArrowRight" || event.key === "PageDown") {
        event.preventDefault();
        setSlideIndex((current) => Math.min(current + 1, slides.length - 1));
      }
      if (event.key === "ArrowLeft" || event.key === "PageUp") {
        event.preventDefault();
        setSlideIndex((current) => Math.max(current - 1, 0));
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [mode, slides.length]);

  useEffect(() => {
    if (mode !== "edit") return;
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
        event.preventDefault();
        addSlideAfterCurrent();
        return;
      }
      if (event.altKey && event.shiftKey && event.key === "ArrowLeft") {
        event.preventDefault();
        reorderSlide(slideIndex, Math.max(0, slideIndex - 1));
        return;
      }
      if (event.altKey && event.shiftKey && event.key === "ArrowRight") {
        event.preventDefault();
        reorderSlide(slideIndex, Math.min(slides.length - 1, slideIndex + 1));
        return;
      }
      if (event.altKey && event.key === "ArrowLeft") {
        event.preventDefault();
        setSlideIndex((current) => Math.max(current - 1, 0));
        return;
      }
      if (event.altKey && event.key === "ArrowRight") {
        event.preventDefault();
        setSlideIndex((current) => Math.min(current + 1, slides.length - 1));
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [mode, slides.length, slideIndex, currentSlide]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant={mode === "edit" ? "default" : "outline"} onClick={() => setMode("edit")}>
          Edit
        </Button>
        <Button variant={mode === "present" ? "default" : "outline"} onClick={() => setMode("present")}>
          Present
        </Button>
        <Button
          variant="outline"
          onClick={() => {
            onSave(serializedDraft);
            setSavedSerialized(serializedDraft);
          }}
          disabled={!isDirty}
        >
          Save deck
        </Button>
        <Button
          variant="outline"
          onClick={addSlideAfterCurrent}
        >
          Add
        </Button>
        <Button variant="outline" onClick={duplicateCurrentSlide}>
          Duplicate
        </Button>
        <Button
          variant="outline"
          disabled={slides.length <= 1}
          onClick={() => {
            if (slides.length <= 1) return;
            const nextSlides = slides.filter((_, idx) => idx !== slideIndex);
            setSlides(nextSlides);
            setSlideIndex((current) => Math.max(0, Math.min(current, nextSlides.length - 1)));
          }}
        >
          Remove slide
        </Button>
        <span className="text-xs text-muted-foreground">
          Use one markdown editor per slide. Drag tabs to reorder. Shortcuts: Ctrl/Cmd+Enter add,
          Alt+←/→ navigate, Alt+Shift+←/→ move.
        </span>
      </div>

      {mode === "edit" ? (
        <div className="space-y-3">
          <div className="flex flex-wrap gap-2">
            {slides.map((slide, idx) => (
              <div
                key={`slide-${idx}`}
                draggable
                onDragStart={(event) => {
                  setDraggingIndex(idx);
                  event.dataTransfer.effectAllowed = "move";
                }}
                onDragOver={(event) => {
                  event.preventDefault();
                  if (dragOverIndex !== idx) setDragOverIndex(idx);
                }}
                onDrop={(event) => {
                  event.preventDefault();
                  if (draggingIndex !== null) reorderSlide(draggingIndex, idx);
                  setDraggingIndex(null);
                  setDragOverIndex(null);
                }}
                onDragEnd={() => {
                  setDraggingIndex(null);
                  setDragOverIndex(null);
                }}
                className={`rounded-md ${dragOverIndex === idx ? "ring-2 ring-primary/40" : ""}`}
                title="Drag to reorder"
              >
                <Button
                  size="sm"
                  variant={idx === slideIndex ? "default" : "outline"}
                  onClick={() => setSlideIndex(idx)}
                >
                  {slideLabel(slide, idx)}
                </Button>
              </div>
            ))}
          </div>
          <MarkdownEditor
            value={currentSlide}
            onChange={(nextSlide) => {
              setSlides((current) =>
                current.map((slide, idx) => (idx === slideIndex ? nextSlide : slide)),
              );
            }}
            showToolbar
            imageUploadHandler={imageUploadHandler}
            placeholder={"# Slide title\n\nWrite content here"}
            contentClassName="min-h-[320px]"
          />
          <div className="rounded-md border border-border bg-card p-4">
            <p className="mb-2 text-xs text-muted-foreground">
              Preview ({slideIndex + 1}/{slides.length})
            </p>
            <MarkdownBody>{currentSlide}</MarkdownBody>
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>
              Slide {slideIndex + 1} of {slides.length}
            </span>
            <div className="flex items-center gap-2">
              <Button
                size="sm"
                variant="outline"
                onClick={() => setSlideIndex((current) => Math.max(current - 1, 0))}
                disabled={slideIndex === 0}
              >
                Previous
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => setSlideIndex((current) => Math.min(current + 1, slides.length - 1))}
                disabled={slideIndex >= slides.length - 1}
              >
                Next
              </Button>
            </div>
          </div>
          <div className="rounded-lg border border-border bg-card p-6 min-h-[360px]">
            <MarkdownBody className="prose-headings:text-2xl prose-p:text-base">
              {slides[slideIndex] ?? ""}
            </MarkdownBody>
          </div>
        </div>
      )}
    </div>
  );
}

/* ── Main project page ── */

export function ProjectDetail() {
  const { companyPrefix, projectId, filter } = useParams<{
    companyPrefix?: string;
    projectId: string;
    filter?: string;
  }>();
  const { companies, selectedCompanyId, setSelectedCompanyId } = useCompany();
  const { openPanel, closePanel } = usePanel();
  const { setBreadcrumbs } = useBreadcrumbs();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  const routeProjectRef = projectId ?? "";
  const routeCompanyId = useMemo(() => {
    if (!companyPrefix) return null;
    const requestedPrefix = companyPrefix.toUpperCase();
    return companies.find((company) => company.issuePrefix.toUpperCase() === requestedPrefix)?.id ?? null;
  }, [companies, companyPrefix]);
  const lookupCompanyId = routeCompanyId ?? selectedCompanyId ?? undefined;
  const canFetchProject = routeProjectRef.length > 0 && (isUuidLike(routeProjectRef) || Boolean(lookupCompanyId));

  const activeTab = routeProjectRef ? resolveProjectTab(location.pathname, routeProjectRef) : null;

  const { data: project, isLoading, error } = useQuery({
    queryKey: [...queryKeys.projects.detail(routeProjectRef), lookupCompanyId ?? null],
    queryFn: () => projectsApi.get(routeProjectRef, lookupCompanyId),
    enabled: canFetchProject,
  });
  const canonicalProjectRef = project ? projectRouteRef(project) : routeProjectRef;
  const projectLookupRef = project?.id ?? routeProjectRef;
  const resolvedCompanyId = project?.companyId ?? selectedCompanyId;

  useEffect(() => {
    if (!project?.companyId || project.companyId === selectedCompanyId) return;
    setSelectedCompanyId(project.companyId, { source: "route_sync" });
  }, [project?.companyId, selectedCompanyId, setSelectedCompanyId]);

  const invalidateProject = () => {
    queryClient.invalidateQueries({ queryKey: queryKeys.projects.detail(routeProjectRef) });
    queryClient.invalidateQueries({ queryKey: queryKeys.projects.detail(projectLookupRef) });
    if (resolvedCompanyId) {
      queryClient.invalidateQueries({ queryKey: queryKeys.projects.list(resolvedCompanyId) });
    }
  };

  const updateProject = useMutation({
    mutationFn: (data: Record<string, unknown>) =>
      projectsApi.update(projectLookupRef, data, resolvedCompanyId ?? lookupCompanyId),
    onSuccess: invalidateProject,
  });

  const uploadImage = useMutation({
    mutationFn: async (file: File) => {
      if (!resolvedCompanyId) throw new Error("No company selected");
      return assetsApi.uploadImage(resolvedCompanyId, file, `projects/${projectLookupRef || "draft"}`);
    },
  });

  useEffect(() => {
    setBreadcrumbs([
      { label: "Projects", href: "/projects" },
      { label: project?.name ?? routeProjectRef ?? "Project" },
    ]);
  }, [setBreadcrumbs, project, routeProjectRef]);

  useEffect(() => {
    if (!project) return;
    if (routeProjectRef === canonicalProjectRef) return;
    if (activeTab === "overview") {
      navigate(`/projects/${canonicalProjectRef}/overview`, { replace: true });
      return;
    }
    if (activeTab === "list") {
      if (filter) {
        navigate(`/projects/${canonicalProjectRef}/issues/${filter}`, { replace: true });
        return;
      }
      navigate(`/projects/${canonicalProjectRef}/issues`, { replace: true });
      return;
    }
    if (activeTab === "presentation") {
      navigate(`/projects/${canonicalProjectRef}/presentation`, { replace: true });
      return;
    }
    navigate(`/projects/${canonicalProjectRef}`, { replace: true });
  }, [project, routeProjectRef, canonicalProjectRef, activeTab, filter, navigate]);

  useEffect(() => {
    if (project) {
      openPanel(<ProjectProperties project={project} onUpdate={(data) => updateProject.mutate(data)} />);
    }
    return () => closePanel();
  }, [project]); // eslint-disable-line react-hooks/exhaustive-deps

  // Redirect bare /projects/:id to /projects/:id/issues
  if (routeProjectRef && activeTab === null) {
    return <Navigate to={`/projects/${canonicalProjectRef}/issues`} replace />;
  }

  if (isLoading) return <PageSkeleton variant="detail" />;
  if (error) return <p className="text-sm text-destructive">{error.message}</p>;
  if (!project) return null;

  const handleTabChange = (tab: ProjectTab) => {
    if (tab === "overview") {
      navigate(`/projects/${canonicalProjectRef}/overview`);
    } else if (tab === "list") {
      navigate(`/projects/${canonicalProjectRef}/issues`);
    } else {
      navigate(`/projects/${canonicalProjectRef}/presentation`);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex items-start gap-3">
        <div className="h-7 flex items-center">
          <ColorPicker
            currentColor={project.color ?? "#6366f1"}
            onSelect={(color) => updateProject.mutate({ color })}
          />
        </div>
        <InlineEditor
          value={project.name}
          onSave={(name) => updateProject.mutate({ name })}
          as="h2"
          className="text-xl font-bold"
        />
      </div>

      {/* Top-level project tabs */}
      <div className="flex items-center gap-1 border-b border-border">
        <button
          className={`px-3 py-2 text-sm font-medium transition-colors border-b-2 ${
            activeTab === "overview"
              ? "border-foreground text-foreground"
              : "border-transparent text-muted-foreground hover:text-foreground"
          }`}
          onClick={() => handleTabChange("overview")}
        >
          Overview
        </button>
        <button
          className={`px-3 py-2 text-sm font-medium transition-colors border-b-2 ${
            activeTab === "list"
              ? "border-foreground text-foreground"
              : "border-transparent text-muted-foreground hover:text-foreground"
          }`}
          onClick={() => handleTabChange("list")}
        >
          List
        </button>
        <button
          className={`px-3 py-2 text-sm font-medium transition-colors border-b-2 ${
            activeTab === "presentation"
              ? "border-foreground text-foreground"
              : "border-transparent text-muted-foreground hover:text-foreground"
          }`}
          onClick={() => handleTabChange("presentation")}
        >
          Presentation
        </button>
      </div>

      {/* Tab content */}
      {activeTab === "overview" && (
        <OverviewContent
          project={project}
          onUpdate={(data) => updateProject.mutate(data)}
          imageUploadHandler={async (file) => {
            const asset = await uploadImage.mutateAsync(file);
            return asset.contentPath;
          }}
        />
      )}

      {activeTab === "list" && project?.id && resolvedCompanyId && (
        <ProjectIssuesList projectId={project.id} companyId={resolvedCompanyId} />
      )}

      {activeTab === "presentation" && (
        <PresentationContent
          description={project.description}
          onSave={(description) => updateProject.mutate({ description })}
          imageUploadHandler={async (file) => {
            const asset = await uploadImage.mutateAsync(file);
            return asset.contentPath;
          }}
        />
      )}
    </div>
  );
}
