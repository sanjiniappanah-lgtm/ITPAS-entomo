const supabase = require('../config/supabase');

function addDays(dateStr, days) {
  const d = new Date(dateStr);
  d.setDate(d.getDate() + days);
  return d.toISOString().split('T')[0];
}

async function getTaskPairs() {
  const { data: tasks, error } = await supabase
    .from('task')
    .select('taskOrder')
    .order('taskOrder');

  if (error || !tasks) return [];

  const pairs = [];
  for (let i = 0; i < tasks.length; i += 2) {
    if (tasks[i + 1]) {
      pairs.push([tasks[i].taskOrder, tasks[i + 1].taskOrder]);
    } else {
      pairs.push([tasks[i].taskOrder, null]);
    }
  }
  return pairs;
}

async function createAssignment(internID, taskID, taskOrder) {
  const { data: task } = await supabase
    .from('task')
    .select('due')
    .eq('taskID', taskID)
    .single();

  const dueDays = task?.due || 7;
  const assignedAt = new Date().toISOString();
  const dueDate = addDays(assignedAt, dueDays);

  const { data, error } = await supabase
    .from('taskAssign')
    .insert([
      {
        internID,
        taskID,
        assignedAt,
        dueDate,
        status: 'In Progress',
      },
    ])
    .select()
    .single();

  if (error) {
    console.error('Error creating assignment:', error);
    return null;
  }
  return data?.assignmentID;
}

async function createNotification(userID, message, type = 'info', link = '') {
  const { error } = await supabase
    .from('notification')
    .insert([
      {
        userID,
        message,
        type,
        link,
        read: 0,
      },
    ]);

  if (error) {
    console.error('Error creating notification:', error);
  }
}

async function unlockPair(internID, numA, numB) {
  const { data: intern } = await supabase
    .from('intern')
    .select('userID')
    .eq('internID', internID)
    .single();

  if (!intern) return;

  const { data: taskA } = await supabase
    .from('task')
    .select('taskID, taskOrder')
    .eq('taskOrder', numA)
    .single();

  let taskB = null;
  if (numB) {
    const resB = await supabase
      .from('task')
      .select('taskID, taskOrder')
      .eq('taskOrder', numB)
      .single();
    taskB = resB.data;
  }

  if (taskA) await createAssignment(internID, taskA.taskID, numA);
  if (taskB) await createAssignment(internID, taskB.taskID, numB);

  const pairLabel = numB ? `Task ${numA} and Task ${numB}` : `Task ${numA}`;
  await createNotification(
    intern.userID,
    `🎉 ${pairLabel} ${numB ? 'have' : 'has'} been unlocked! Keep up the great work.`,
    'success',
    '/intern/tasks.html'
  );

  const { data: managers } = await supabase
    .from('user')
    .select('userID')
    .eq('role', 'manager');

  const { data: user } = await supabase
    .from('user')
    .select('name')
    .eq('userID', intern.userID)
    .single();

  if (managers && managers.length) {
    for (const m of managers) {
      await createNotification(
        m.userID,
        `${user?.name || 'An intern'} has progressed to ${pairLabel}.`,
        'info',
        '/manager/progress.html'
      );
    }
  }
}

async function assignInitialTasks(internID) {
  const { data: task1 } = await supabase
    .from('task')
    .select('taskID, taskOrder')
    .eq('taskOrder', 1)
    .single();

  const { data: task2 } = await supabase
    .from('task')
    .select('taskID, taskOrder')
    .eq('taskOrder', 2)
    .single();

  if (task1) await createAssignment(internID, task1.taskID, 1);
  if (task2) await createAssignment(internID, task2.taskID, 2);
}

async function checkAndUnlockNextPair(internID) {
  const { data: assignments } = await supabase
    .from('taskAssign')
    .select('*, task:taskID(taskOrder)')
    .eq('internID', internID);

  if (!assignments) return;

  const normalized = assignments.map((a) => ({
    ...a,
    taskOrder: a.task?.taskOrder,
  }));

  const pairs = await getTaskPairs();
  const submittedStatuses = ['Pending Review', 'Completed'];

  for (let i = 0; i < pairs.length; i++) {
    const [numA, numB] = pairs[i];
    const assignA = normalized.find((a) => a.taskOrder === numA);
    const assignB = numB ? normalized.find((a) => a.taskOrder === numB) : null;

    if (!assignA) continue;
    if (numB && !assignB) continue;

    const aSubmitted = submittedStatuses.includes(assignA.status);
    const bSubmitted = !numB || (assignB && submittedStatuses.includes(assignB.status));

    if (!aSubmitted || !bSubmitted) continue;

    const nextPair = pairs[i + 1];
    if (!nextPair) continue;

    const [numC, numD] = nextPair;
    const alreadyUnlocked =
      normalized.find((a) => a.taskOrder === numC) ||
      (numD && normalized.find((a) => a.taskOrder === numD));

    if (alreadyUnlocked) continue;

    await unlockPair(internID, numC, numD);
  }
}

module.exports = {
  getTaskPairs,
  createAssignment,
  createNotification,
  assignInitialTasks,
  checkAndUnlockNextPair,
  unlockPair,
};
