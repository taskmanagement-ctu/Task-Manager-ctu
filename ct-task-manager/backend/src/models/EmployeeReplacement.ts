import mongoose, { Schema, Document } from 'mongoose';

export type ReplacementTransferMode = 'replace_remove' | 'keep_both';
export type ReplacementSelectionScope = 'all' | 'selected';
export type ReplacementStatus = 'active' | 'reversed' | 'partially_reversed';
export type AffectedTaskReversalState = 'pending' | 'reverted' | 'skipped_changed' | 'failed';

export interface IEmployeeSnapshot {
  universityId: string;
  name: string;
  email: string;
  department: string | null;
  role: string;
}

export interface IAssignmentStateSnapshot {
  assignedTo: mongoose.Types.ObjectId | null;
  delegatedTo: mongoose.Types.ObjectId | null;
  coAssignees: mongoose.Types.ObjectId[];
  assignmentMode: 'individual' | 'shared';
}

export interface IAffectedTaskSnapshot {
  taskId: mongoose.Types.ObjectId;
  customTaskId: string;
  taskTitle: string;
  taskStatus: string;
  isSubtask: boolean;
  previous: IAssignmentStateSnapshot;
  after: IAssignmentStateSnapshot;
  reversalState?: AffectedTaskReversalState;
  reversalNote?: string | null;
}

export interface IEmployeeReplacement extends Document {
  oldEmployeeId: mongoose.Types.ObjectId;
  newEmployeeId: mongoose.Types.ObjectId;
  oldEmployeeSnapshot: IEmployeeSnapshot;
  newEmployeeSnapshot: IEmployeeSnapshot;
  performedBy: mongoose.Types.ObjectId;
  performedBySnapshot: IEmployeeSnapshot;
  replacementDate: Date;
  transferMode: ReplacementTransferMode;
  selectionScope?: ReplacementSelectionScope;
  reason: string;
  status: ReplacementStatus;
  summary: {
    totalMatched: number;
    succeeded: number;
    failed: number;
    skipped: number;
    subtasksCount: number;
    statusCounts: {
      pending: number;
      in_progress: number;
      submitted_for_review: number;
      completed: number;
      approved: number;
      rejected: number;
      on_hold: number;
    };
  };
  affectedTasks: IAffectedTaskSnapshot[];
  reversedBy?: mongoose.Types.ObjectId | null;
  reversedBySnapshot?: IEmployeeSnapshot | null;
  reversedAt?: Date | null;
  reversalReason?: string | null;
  reversalSummary?: {
    total: number;
    reverted: number;
    skippedChanged: number;
    failed: number;
  } | null;
  createdAt: Date;
  updatedAt: Date;
}

const employeeSnapshotSchema = new Schema<IEmployeeSnapshot>(
  {
    universityId: { type: String, default: '' },
    name: { type: String, default: '' },
    email: { type: String, default: '' },
    department: { type: String, default: null },
    role: { type: String, default: 'staff' },
  },
  { _id: false }
);

const assignmentStateSchema = new Schema<IAssignmentStateSnapshot>(
  {
    assignedTo: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    delegatedTo: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    coAssignees: [{ type: Schema.Types.ObjectId, ref: 'User', default: [] }],
    assignmentMode: {
      type: String,
      enum: ['individual', 'shared'],
      default: 'individual',
    },
  },
  { _id: false }
);

const affectedTaskSchema = new Schema<IAffectedTaskSnapshot>(
  {
    taskId: { type: Schema.Types.ObjectId, ref: 'Task', required: true },
    customTaskId: { type: String, default: '' },
    taskTitle: { type: String, default: '' },
    taskStatus: { type: String, default: '' },
    isSubtask: { type: Boolean, default: false },
    previous: { type: assignmentStateSchema, required: true },
    after: { type: assignmentStateSchema, required: true },
    reversalState: {
      type: String,
      enum: ['pending', 'reverted', 'skipped_changed', 'failed'],
      default: 'pending',
    },
    reversalNote: { type: String, default: null },
  },
  { _id: false }
);

const employeeReplacementSchema = new Schema<IEmployeeReplacement>(
  {
    oldEmployeeId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    newEmployeeId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    oldEmployeeSnapshot: { type: employeeSnapshotSchema, required: true },
    newEmployeeSnapshot: { type: employeeSnapshotSchema, required: true },
    performedBy: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    performedBySnapshot: { type: employeeSnapshotSchema, required: true },
    replacementDate: { type: Date, default: Date.now, index: true },
    transferMode: {
      type: String,
      enum: ['replace_remove', 'keep_both'],
      required: true,
    },
    selectionScope: {
      type: String,
      enum: ['all', 'selected'],
      default: 'all',
    },
    reason: {
      type: String,
      required: true,
      trim: true,
      maxlength: 1000,
    },
    status: {
      type: String,
      enum: ['active', 'reversed', 'partially_reversed'],
      default: 'active',
      index: true,
    },
    summary: {
      totalMatched: { type: Number, default: 0 },
      succeeded: { type: Number, default: 0 },
      failed: { type: Number, default: 0 },
      skipped: { type: Number, default: 0 },
      subtasksCount: { type: Number, default: 0 },
      statusCounts: {
        pending: { type: Number, default: 0 },
        in_progress: { type: Number, default: 0 },
        submitted_for_review: { type: Number, default: 0 },
        completed: { type: Number, default: 0 },
        approved: { type: Number, default: 0 },
        rejected: { type: Number, default: 0 },
        on_hold: { type: Number, default: 0 },
      },
    },
    affectedTasks: { type: [affectedTaskSchema], default: [] },
    reversedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    reversedBySnapshot: { type: employeeSnapshotSchema, default: null },
    reversedAt: { type: Date, default: null },
    reversalReason: { type: String, trim: true, maxlength: 1000, default: null },
    reversalSummary: {
      type: new Schema(
        {
          total: { type: Number, default: 0 },
          reverted: { type: Number, default: 0 },
          skippedChanged: { type: Number, default: 0 },
          failed: { type: Number, default: 0 },
        },
        { _id: false }
      ),
      default: null,
    },
  },
  {
    timestamps: true,
    toJSON: { virtuals: true },
    toObject: { virtuals: true },
  }
);

employeeReplacementSchema.index({ oldEmployeeId: 1, status: 1 });
employeeReplacementSchema.index({ newEmployeeId: 1, status: 1 });

const EmployeeReplacement = mongoose.model<IEmployeeReplacement>(
  'EmployeeReplacement',
  employeeReplacementSchema,
  'employee_replacements'
);

export default EmployeeReplacement;
