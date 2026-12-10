import { Router } from 'express';
import { config } from '../config.js';
import { repo } from '../db/index.js';
import { zaloRepo } from '../zalo/zaloRepo.js';

export const reportsRouter = Router();

reportsRouter.get('/summary', async (_req, res, next) => {
  try {
    const [projects, departments, agents, tasks, approvals, knowledge, skills, zaloSummary] =
      await Promise.all([
        repo.listProjects(),
        repo.listDepartments(),
        repo.listAgents(),
        repo.listTasks(),
        repo.listApprovals(),
        repo.listKnowledge(),
        repo.listSkills(),
        config.useSupabase ? zaloRepo.getZaloSummary().catch(() => null) : Promise.resolve(null),
      ]);

    const agentDeptMap = new Map(agents.map((a) => [a.id, a.department_id]));
    const activeProjects = projects.filter((p) => p.status === 'active').length;
    const specialistAgents = agents.filter((a) => a.department_id !== null);
    const activeAgents = specialistAgents.filter((a) => a.status === 'active').length;
    const inProgressTasks = tasks.filter((t) =>
      ['QUEUED', 'IN_PROGRESS', 'REVIEWING', 'CEO_REVIEW', 'REWORK', 'WAITING_ANTIGRAVITY', 'WAITING_CHATGPT'].includes(t.status)
    ).length;
    const completedTasks = tasks.filter((t) => t.status === 'COMPLETED');
    const pendingApprovals = approvals.filter((a) => a.status === 'pending');

    const evaluatedTasks = tasks.filter(
      (t) => t.status === 'COMPLETED' || t.status === 'REWORK' || t.rework_count > 0
    );
    const firstPassCount = completedTasks.filter((t) => t.rework_count === 0).length;
    const firstPassRate =
      evaluatedTasks.length > 0 ? Math.round((firstPassCount / evaluatedTasks.length) * 100) : null;

    const todayStr = new Date().toISOString().slice(0, 10);
    const onTimeCompleted = completedTasks.filter(
      (t) => !t.due_date || t.updated_at.slice(0, 10) <= t.due_date
    ).length;
    const onTimeRate =
      completedTasks.length > 0 ? Math.round((onTimeCompleted / completedTasks.length) * 100) : null;

    const avgRework =
      evaluatedTasks.length > 0
        ? Number(
            (
              evaluatedTasks.reduce((sum, t) => sum + t.rework_count, 0) / evaluatedTasks.length
            ).toFixed(2)
          )
        : null;

    const byDepartment = departments.map((dept) => {
      const deptTasks = tasks.filter(
        (t) => t.assignee_agent_id && agentDeptMap.get(t.assignee_agent_id) === dept.id
      );
      const deptCompleted = deptTasks.filter((t) => t.status === 'COMPLETED');
      const deptActive = deptTasks.filter((t) =>
        ['NEW', 'PLANNING', 'PENDING_APPROVAL', 'QUEUED', 'IN_PROGRESS', 'REVIEWING', 'CEO_REVIEW', 'REWORK', 'WAITING_ANTIGRAVITY', 'WAITING_CHATGPT'].includes(
          t.status
        )
      );
      const deptEval = deptTasks.filter(
        (t) => t.status === 'COMPLETED' || t.status === 'REWORK' || t.rework_count > 0
      );
      const deptFirstPass = deptCompleted.filter((t) => t.rework_count === 0).length;
      const rate = deptEval.length > 0 ? Math.round((deptFirstPass / deptEval.length) * 100) : null;
      const deptOnTime = deptCompleted.filter(
        (t) => !t.due_date || t.updated_at.slice(0, 10) <= t.due_date
      ).length;
      const deptOnTimeRate =
        deptCompleted.length > 0 ? Math.round((deptOnTime / deptCompleted.length) * 100) : null;
      const deptAvgRework =
        deptEval.length > 0
          ? Number((deptEval.reduce((sum, t) => sum + t.rework_count, 0) / deptEval.length).toFixed(2))
          : null;

      return {
        department_id: dept.id,
        code: dept.code,
        name: dept.name,
        agent_count: agents.filter((a) => a.department_id === dept.id).length,
        total_tasks: deptTasks.length,
        completed_count: deptCompleted.length,
        active_count: deptActive.length,
        first_pass_rate: rate,
        on_time_rate: deptOnTimeRate,
        avg_rework_rounds: deptAvgRework,
      };
    });

    res.json({
      data: {
        generated_at: new Date().toISOString(),
        today: todayStr,
        kpis: {
          active_projects: activeProjects,
          total_projects: projects.length,
          total_agents: specialistAgents.length,
          active_agents: activeAgents,
          in_progress_tasks: inProgressTasks,
          completed_tasks: completedTasks.length,
          total_tasks: tasks.length,
          pending_approvals: pendingApprovals.length,
          pending_red_approvals: pendingApprovals.filter((a) => a.level === 'red').length,
          pending_yellow_approvals: pendingApprovals.filter((a) => a.level === 'yellow').length,
          first_pass_rate: firstPassRate,
          on_time_rate: onTimeRate,
          avg_rework_rounds: avgRework,
          knowledge_count: knowledge.length,
          skills_count: skills.length,
        },
        by_department: byDepartment,
        zalo: zaloSummary,
      },
    });
  } catch (err) {
    next(err);
  }
});
