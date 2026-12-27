import React, { useEffect, useRef, useState } from "react";
import {
  DndContext, DragOverlay, KeyboardSensor, PointerSensor, pointerWithin, rectIntersection,
  useDraggable, useDroppable, useSensor, useSensors,
} from "@dnd-kit/core";
import { GripVertical, History, Pencil } from "lucide-react";
import { stages, isDue } from "../fields.js";
import { moveCard } from "./board.js";

function keyboardStep(event, { context, currentCoordinates }) {
  const delta = { ArrowLeft: -1, ArrowRight: 1 }[event.code];
  if (!delta) return;
  event.preventDefault();
  const current = context.over?.id ?? context.active.data.current.stage;
  const from = context.droppableRects.get(current);
  const to = context.droppableRects.get(stages[stages.indexOf(current) + delta]);
  if (from && to) return { x: currentCoordinates.x + to.left - from.left, y: currentCoordinates.y };
}

function Card({ item, today, move, busy, edit, timeline }) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, isDragging } = useDraggable({
    id: item._id, data: item, disabled: busy,
  });
  const label = item.company + " - " + item.role;
  return (
    <div ref={setNodeRef} className={"kanban-card" + (isDragging ? " dragging" : "")}>
      <div className="line">
        <strong>{item.company}</strong>
        <button ref={setActivatorNodeRef} className="grip" {...attributes} {...listeners}
          disabled={busy} aria-label={"Drag " + label}><GripVertical size={18} /></button>
      </div>
      <div>{item.role}</div>
      <div className="card-meta">
        {item.priority && <small className={"priority " + item.priority}>{item.priority}</small>}
        <span className={isDue(item, today) ? "due" : "muted"}>
          {item.stage === "Closed" ? item.closedReason || "Closed" :
            !item.followUp ? "No follow-up" : item.followUp === today ? "Due today" : (isDue(item, today) ? "Overdue: " : "Follow-up ") + item.followUp}
        </span>
      </div>
      <div className="card-actions">
        <select disabled={busy} data-move={item._id} aria-label={"Move " + label}
          value={item.stage} onChange={e => move(item, e.target.value, "select")}>
          {stages.map(stage => <option key={stage}>{stage}</option>)}
        </select>
        <button disabled={busy} aria-label={"Timeline for " + label} onClick={() => timeline(item)}><History size={16} /></button>
        <button disabled={busy} aria-label={"Edit " + label} onClick={() => edit(item)}><Pencil size={16} /></button>
      </div>
    </div>
  );
}

function Column({ stage, items, ...props }) {
  const { setNodeRef, isOver } = useDroppable({ id: stage });
  return (
    <div ref={setNodeRef} role="group" aria-label={stage}
      className={"kanban-column t" + stages.indexOf(stage) + (isOver ? " over" : "")}>
      <h3 className="line">{stage}<span>{items.length}</span></h3>
      {!items.length && <p className="muted">No applications</p>}
      {items.map(item => <Card key={item._id} item={item} {...props} />)}
    </div>
  );
}

export default function Kanban({ items, request, reload, ...props }) {
  const [dragged, drag] = useState(null);
  const [preview, setPreview] = useState(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const focus = useRef(null);
  const board = useRef(null);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: keyboardStep, scrollBehavior: "auto" }),
  );
  useEffect(() => {
    setPreview(null);
    setBusy(false);
  }, [items]);

  useEffect(() => {
    if (!busy && focus.current) {
      const { id, control } = focus.current;
      const select = board.current.querySelector('[data-move="' + id + '"]');
      const target = control === "select" ? select : select?.closest(".kanban-card").querySelector(".grip");
      (target || board.current).focus();
      focus.current = null;
    }
  }, [busy]);

  async function move(item, stage, control) {
    if (busy || !stage || stage === item.stage) return;
    setError("");
    setBusy(true);
    focus.current = { id: item._id, control };
    setMessage("Moving " + item.company + " to " + stage + "...");
    try {
      await moveCard(request, item, stage, setPreview);
      setMessage(item.company + " moved to " + stage + ".");
      reload();
    } catch (e) {
      setBusy(false);
      setPreview(null);
      setMessage("");
      setError(e.status === 409 ? "This card changed elsewhere. Reload before moving it again."
        : "Move could not be confirmed. Restored the previous stage. " + e.message);
    }
  }
  const cards = items.map(item => item._id === preview?._id ? preview : item);
  return (
    <div className="kanban" ref={board} tabIndex={-1}>
      <p className="muted">Drag a handle or choose a stage on a card. With a handle focused, press Space, use Left or Right, then Space to drop or Escape to cancel.</p>
      <div role="status">{message}</div>
      {error && <div role="alert">{error}<button onClick={() => {
        setError(""); reload();
      }}>Reload board</button></div>}
      <DndContext sensors={sensors}
        collisionDetection={args => args.pointerCoordinates ? pointerWithin(args) : rectIntersection(args)}
        onDragStart={({ active }) => { drag(active.data.current); setError(""); setMessage(""); }}
        onDragCancel={() => { drag(null); setMessage("Move cancelled."); }}
        onDragEnd={({ active, over }) => {
          drag(null);
          if (over) move(active.data.current, over.id, "handle");
          else setMessage("Move cancelled.");
        }}>
        <div className="kanban-track" aria-label="Application stages" role="region" tabIndex={0}>
          {stages.map(stage => <Column key={stage} stage={stage} items={cards.filter(item => item.stage === stage)}
            move={move} busy={busy} {...props} />)}
        </div>
        <DragOverlay dropAnimation={null}>
          {dragged && <div className="kanban-card shadow"><strong>{dragged.company}</strong>{dragged.role}</div>}
        </DragOverlay>
      </DndContext>
    </div>
  );
}
