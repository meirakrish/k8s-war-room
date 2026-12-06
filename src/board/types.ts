export type TaskStatus = "open" | "closed" | "inProgress";
export type PostType = "finding" | "hypothesis" | "decision";

export interface Task {
  id: string;
  status: TaskStatus;
  description: string;
  author: string;
  claimedBy?: string;
  forAgent: string;
}

export interface Post {
  taskId?: string;
  author: string;
  text: string;
  evidence: string;
  type: PostType;
}

export interface Board {
  /** True for a board opened from a saved run: it shows what was saved and refuses every change. */
  readonly readOnly?: boolean;
  listOpenTasks(agent: string): Promise<Task[]>;
  listAllTasks(): Promise<Task[]>;

  addTask(agent: string, description: string, forAgent: string): Promise<string>;
  claimTask(agent: string, taskId: string): Promise<boolean>;
  completeTask(agent: string, taskId: string): Promise<boolean>;

  addPost(agent: string, type: PostType, text: string, evidence: string, taskId?: string): Promise<void>;
  listTaskPosts(taskId: string): Promise<Post[]>;
  listAllPosts(): Promise<Post[]>;
}
