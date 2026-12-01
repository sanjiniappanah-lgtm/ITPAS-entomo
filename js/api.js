/**
 * ITPAS — Direct Supabase Client
 * Enables 100% serverless operation on GitHub Pages.
 */

const SUPABASE_CONFIG = {
  url: 'https://edwazkvpxtakdzdqsuor.supabase.co',
  anonKey: 'sb_publishable_N-oWhFpsBEvrK866-vt70A_fuYN7l_P',
};

// Ensure Supabase JS & bcryptjs are loaded
function loadScript(src) {
  return new Promise((resolve, reject) => {
    if (document.querySelector(`script[src="${src}"]`)) return resolve();
    const script = document.createElement('script');
    script.src = src;
    script.onload = () => resolve();
    script.onerror = (err) => reject(err);
    document.head.appendChild(script);
  });
}

let _supabaseClient = null;
let _depsPromise = null;

async function getSupabase() {
  if (_supabaseClient) return _supabaseClient;
  if (!_depsPromise) {
    _depsPromise = Promise.all([
      window.supabase ? Promise.resolve() : loadScript('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2'),
      (window.dcodeIO?.bcrypt || window.bcrypt) ? Promise.resolve() : loadScript('https://cdn.jsdelivr.net/npm/bcryptjs@2.4.3/dist/bcrypt.min.js'),
    ]);
  }
  await _depsPromise;
  if (!_supabaseClient) {
    _supabaseClient = window.supabase.createClient(SUPABASE_CONFIG.url, SUPABASE_CONFIG.anonKey);
  }
  return _supabaseClient;
}

function getBcrypt() {
  return window.dcodeIO?.bcrypt || window.bcrypt;
}

function addDays(dateStr, days) {
  const d = new Date(dateStr);
  d.setDate(d.getDate() + days);
  return d.toISOString().split('T')[0];
}

// ─── Mappers ─────────────────────────────────────────────────────────────────

function mapUser(row) {
  if (!row) return null;
  return {
    id: String(row.userID),
    email: row.email,
    name: row.name,
    phone: row.phoneNum || '',
    photo: row.image || '',
    role: row.role,
    status: row.status || 'active',
    createdAt: row.created_at,
  };
}

function mapIntern(row) {
  if (!row) return null;
  return {
    id: String(row.internID),
    userId: String(row.userID),
    university: row.university || '',
    course: row.course || '',
    startDate: row.startDate || '',
    endDate: row.endDate || '',
    createdAt: row.created_at || null,
  };
}

function mapTask(row) {
  if (!row) return null;
  return {
    id: String(row.taskID),
    taskNumber: row.taskOrder,
    title: row.title,
    description: row.description || '',
    due: row.due || 7,
    dueDate: '',
    order: row.taskOrder,
    createdAt: row.created_at,
  };
}

function mapAssignment(row) {
  if (!row) return null;
  return {
    id: String(row.assignmentID),
    internId: String(row.internID),
    taskId: String(row.taskID),
    taskNumber: row.taskOrder,
    status: row.status,
    assignedAt: row.assignedAt,
    dueDate: row.dueDate || '',
    unlockedAt: row.assignedAt,
    createdAt: row.created_at,
  };
}

function mapSubmission(row, file) {
  if (!row) return null;
  return {
    id: String(row.submissionID),
    assignmentId: String(row.assignmentID),
    internId: String(row.internID),
    taskId: String(row.taskID),
    taskNumber: row.taskOrder,
    freeText: row.details || '',
    status: row.status,
    submittedAt: row.created_at,
    fileName: file?.fileName || '',
    fileType: file?.fileType || '',
    fileData: file?.filePath || null,
  };
}

const ACTION_TO_STATUS = {
  completed: 'Completed',
  revision: 'Request Revision',
  Completed: 'Completed',
  'Request Revision': 'Request Revision',
};

const STATUS_TO_ACTION = {
  Completed: 'completed',
  'Request Revision': 'revision',
};

function mapReview(row) {
  if (!row) return null;
  return {
    id: String(row.reviewID),
    submissionId: String(row.submissionID),
    managerId: String(row.reviewerID),
    comments: row.feedback || '',
    status: ACTION_TO_STATUS[row.action] || row.action,
    reviewedAt: row.created_at,
  };
}

function mapDailyReport(row) {
  if (!row) return null;
  return {
    id: String(row.reportID),
    internId: String(row.internID),
    date: row.reportDate,
    tasksAssigned: row.taskAssigned || '',
    activities: row.Activities || '',
    responsibilities: row.Responsibilities || '',
    gained: row.Gained || '',
    improvement: row.Target || '',
    problemsFaced: row.Problem || '',
    additionalQuestions: row.Question || '',
    submittedAt: row.created_at,
  };
}

function mapNotification(row) {
  if (!row) return null;
  return {
    id: String(row.notificationID),
    userId: String(row.userID),
    message: row.message,
    type: row.type || 'info',
    link: row.link || '',
    read: Boolean(row.read),
    createdAt: row.created_at,
  };
}

// ─── API Implementation ──────────────────────────────────────────────────────

const API = {
  getToken() {
    try {
      const session = JSON.parse(sessionStorage.getItem('itpas_session'));
      return session?.token || null;
    } catch {
      return null;
    }
  },

  setToken(token) {
    const session = JSON.parse(sessionStorage.getItem('itpas_session') || '{}');
    session.token = token;
    sessionStorage.setItem('itpas_session', JSON.stringify(session));
  },

  async login(identifier, password) {
    const sb = await getSupabase();
    const bcrypt = getBcrypt();

    const { data: user, error } = await sb
      .from('user')
      .select('*')
      .ilike('email', identifier.trim())
      .single();

    if (error || !user) {
      return { success: false, message: 'Account not found or invalid credentials.' };
    }

    let isMatch = false;
    if (bcrypt) {
      isMatch = bcrypt.compareSync(password, user.password);
    } else {
      isMatch = password === user.password;
    }

    if (!isMatch) {
      return { success: false, message: 'Account not found or invalid credentials.' };
    }

    if (user.status === 'inactive') {
      return { success: false, message: 'Your account is inactive. Please contact the administrator.' };
    }

    const token = 'sb_token_' + user.userID + '_' + Date.now();
    const session = {
      userId: String(user.userID),
      role: user.role,
      name: user.name,
      email: user.email,
      token,
      loggedInAt: new Date().toISOString(),
    };

    return { success: true, token, session };
  },

  async getMe() {
    const sb = await getSupabase();
    const session = JSON.parse(sessionStorage.getItem('itpas_session') || '{}');
    if (!session.userId) throw new Error('Not authenticated');

    const { data: user, error } = await sb
      .from('user')
      .select('*')
      .eq('userID', session.userId)
      .single();

    if (error || !user) throw new Error('User not found');
    return mapUser(user);
  },

  async bootstrap() {
    const sb = await getSupabase();
    const session = JSON.parse(sessionStorage.getItem('itpas_session') || '{}');
    const userId = session.userId;
    const role = session.role;

    if (!userId) throw new Error('Not authenticated');

    let users = [];
    let interns = [];
    let assignments = [];
    let submissions = [];
    let dailyReports = [];

    if (role === 'manager') {
      const { data: allUsers } = await sb.from('user').select('*');
      users = (allUsers || []).map(mapUser);

      const { data: allInterns } = await sb.from('intern').select('*');
      interns = (allInterns || []).map(mapIntern);

      const { data: allAssign } = await sb.from('taskAssign').select('*, task:taskID(taskOrder)');
      assignments = (allAssign || []).map((a) =>
        mapAssignment({ ...a, taskOrder: a.task?.taskOrder })
      );

      const { data: allSubs } = await sb.from('submission').select('*, taskAssign!inner(internID, taskID, task:taskID(taskOrder)), submissionFile(*)').order('created_at', { ascending: false });
      submissions = (allSubs || []).map((s) => {
        const file = s.submissionFile?.[0] || null;
        return mapSubmission(
          { ...s, internID: s.taskAssign?.internID, taskID: s.taskAssign?.taskID, taskOrder: s.taskAssign?.task?.taskOrder },
          file
        );
      });

      const { data: allReports } = await sb.from('dailyReport').select('*').order('created_at', { ascending: false });
      dailyReports = (allReports || []).map(mapDailyReport);
    } else {
      const { data: singleUser } = await sb.from('user').select('*').eq('userID', userId).single();
      users = singleUser ? [mapUser(singleUser)] : [];

      const { data: intern } = await sb.from('intern').select('*').eq('userID', userId).single();
      interns = intern ? [mapIntern(intern)] : [];
      const internID = intern?.internID;

      if (internID) {
        const { data: internAssign } = await sb.from('taskAssign').select('*, task:taskID(taskOrder)').eq('internID', internID);
        assignments = (internAssign || []).map((a) =>
          mapAssignment({ ...a, taskOrder: a.task?.taskOrder })
        );

        const { data: internSubs } = await sb.from('submission').select('*, taskAssign!inner(internID, taskID, task:taskID(taskOrder)), submissionFile(*)').eq('taskAssign.internID', internID).order('created_at', { ascending: false });
        submissions = (internSubs || []).map((s) => {
          const file = s.submissionFile?.[0] || null;
          return mapSubmission(
            { ...s, internID: s.taskAssign?.internID, taskID: s.taskAssign?.taskID, taskOrder: s.taskAssign?.task?.taskOrder },
            file
          );
        });

        const { data: internReports } = await sb.from('dailyReport').select('*').eq('internID', internID).order('created_at', { ascending: false });
        dailyReports = (internReports || []).map(mapDailyReport);
      }
    }

    const { data: allTasks } = await sb.from('task').select('*').order('taskOrder');
    const tasks = (allTasks || []).map(mapTask);

    const { data: allReviews } = await sb.from('review').select('*').order('created_at', { ascending: false });
    const reviews = (allReviews || []).map(mapReview);

    const { data: notifs } = await sb.from('notification').select('*').eq('userID', userId).order('created_at', { ascending: false });
    const notifications = (notifs || []).map(mapNotification);

    return {
      users,
      interns,
      tasks,
      assignments,
      submissions,
      feedback: reviews,
      dailyReports,
      notifications,
    };
  },

  async updateUser(id, data) {
    const sb = await getSupabase();
    const bcrypt = getBcrypt();

    const updatePayload = {
      updated_at: new Date().toISOString(),
    };
    if (data.name !== undefined) updatePayload.name = data.name;
    if (data.email !== undefined) updatePayload.email = data.email;
    if (data.phone !== undefined) updatePayload.phoneNum = data.phone;
    if (data.photo !== undefined) updatePayload.image = data.photo;
    if (data.password) {
      updatePayload.password = bcrypt ? bcrypt.hashSync(data.password, 10) : data.password;
    }

    const { data: updated, error } = await sb
      .from('user')
      .update(updatePayload)
      .eq('userID', id)
      .select()
      .single();

    if (error) throw new Error(error.message);
    return mapUser(updated);
  },

  async createIntern(data) {
    const sb = await getSupabase();
    const bcrypt = getBcrypt();

    const { data: existing } = await sb.from('user').select('userID').ilike('email', data.email.trim()).single();
    if (existing) throw new Error('Email already exists');

    const hashedPassword = bcrypt ? bcrypt.hashSync(data.password, 10) : data.password;

    const { data: userResult, error: userError } = await sb
      .from('user')
      .insert([
        {
          email: data.email.trim(),
          name: data.name,
          password: hashedPassword,
          role: 'intern',
          phoneNum: data.phone || '',
          image: data.photo || '',
          status: 'active',
        },
      ])
      .select()
      .single();

    if (userError) throw new Error(userError.message);

    const { data: internResult, error: internError } = await sb
      .from('intern')
      .insert([
        {
          userID: userResult.userID,
          university: data.university || '',
          course: data.course || '',
          startDate: data.startDate || '',
          endDate: data.endDate || '',
        },
      ])
      .select()
      .single();

    if (internError) throw new Error(internError.message);

    // Assign Task 1 & 2
    const { data: task1 } = await sb.from('task').select('*').eq('taskOrder', 1).single();
    const { data: task2 } = await sb.from('task').select('*').eq('taskOrder', 2).single();
    const assignedAt = new Date().toISOString();

    if (task1) {
      await sb.from('taskAssign').insert([
        {
          internID: internResult.internID,
          taskID: task1.taskID,
          assignedAt,
          dueDate: addDays(assignedAt, task1.due || 7),
          status: 'In Progress',
        },
      ]);
    }
    if (task2) {
      await sb.from('taskAssign').insert([
        {
          internID: internResult.internID,
          taskID: task2.taskID,
          assignedAt,
          dueDate: addDays(assignedAt, task2.due || 7),
          status: 'In Progress',
        },
      ]);
    }

    // Welcome Notification
    await sb.from('notification').insert([
      {
        userID: userResult.userID,
        message: 'Welcome to InternSpect! Task 1 and Task 2 have been assigned to you.',
        type: 'success',
        link: '/intern/tasks.html',
        read: 0,
      },
    ]);

    const { data: managers } = await sb.from('user').select('userID').eq('role', 'manager');
    if (managers) {
      for (const m of managers) {
        await sb.from('notification').insert([
          {
            userID: m.userID,
            message: `👤 New intern ${data.name} has been registered. Task 1 & 2 auto-assigned.`,
            type: 'success',
            link: '/manager/interns.html',
            read: 0,
          },
        ]);
      }
    }

    return {
      user: mapUser(userResult),
      intern: mapIntern(internResult),
    };
  },

  async updateIntern(id, data) {
    const sb = await getSupabase();
    const { data: updated, error } = await sb
      .from('intern')
      .update({
        university: data.university,
        course: data.course,
        startDate: data.startDate,
        endDate: data.endDate,
      })
      .eq('internID', id)
      .select()
      .single();

    if (error) throw new Error(error.message);
    return mapIntern(updated);
  },

  async deleteIntern(id) {
    const sb = await getSupabase();
    const { data: intern } = await sb.from('intern').select('userID').eq('internID', id).single();
    if (!intern) throw new Error('Intern not found');

    const { error } = await sb.from('user').delete().eq('userID', intern.userID);
    if (error) throw new Error(error.message);
    return { success: true };
  },

  async resetInternPassword(id, newPassword) {
    const sb = await getSupabase();
    const bcrypt = getBcrypt();
    const { data: intern } = await sb.from('intern').select('userID').eq('internID', id).single();
    if (!intern) throw new Error('Intern not found');

    const hashedPassword = bcrypt ? bcrypt.hashSync(newPassword, 10) : newPassword;
    const { error } = await sb.from('user').update({ password: hashedPassword }).eq('userID', intern.userID);
    if (error) throw new Error(error.message);
    return { success: true };
  },

  async updateInternStatus(id, status) {
    const sb = await getSupabase();
    const { data: intern } = await sb.from('intern').select('userID').eq('internID', id).single();
    if (!intern) throw new Error('Intern not found');

    const { error } = await sb.from('user').update({ status }).eq('userID', intern.userID);
    if (error) throw new Error(error.message);
    return { success: true, status };
  },

  async overrideUnlockTask(internId, taskId) {
    const sb = await getSupabase();
    const { data: task } = await sb.from('task').select('*').eq('taskID', taskId).single();
    if (!task) throw new Error('Task not found');

    const { data: existing } = await sb.from('taskAssign').select('*').eq('internID', internId).eq('taskID', taskId).single();
    if (existing) throw new Error('Task already assigned');

    const assignedAt = new Date().toISOString();
    const { error } = await sb.from('taskAssign').insert([
      {
        internID: internId,
        taskID: taskId,
        assignedAt,
        dueDate: addDays(assignedAt, task.due || 7),
        status: 'In Progress',
      },
    ]);

    if (error) throw new Error(error.message);
    return { success: true };
  },

  async createTask(data) {
    const sb = await getSupabase();
    const { data: task, error } = await sb
      .from('task')
      .insert([
        {
          taskOrder: data.taskNumber,
          title: data.title,
          description: data.description || '',
          due: data.due || 7,
        },
      ])
      .select()
      .single();

    if (error) throw new Error(error.message);
    return mapTask(task);
  },

  async updateTask(id, data) {
    const sb = await getSupabase();
    const { data: task, error } = await sb
      .from('task')
      .update({
        taskOrder: data.taskNumber,
        title: data.title,
        description: data.description || '',
        due: data.due || 7,
        updated_at: new Date().toISOString(),
      })
      .eq('taskID', id)
      .select()
      .single();

    if (error) throw new Error(error.message);
    return mapTask(task);
  },

  async deleteTask(id) {
    const sb = await getSupabase();
    const { error } = await sb.from('task').delete().eq('taskID', id);
    if (error) throw new Error(error.message);
    return { success: true };
  },

  async reorderTasks(orderedIds) {
    const sb = await getSupabase();
    for (let idx = 0; idx < orderedIds.length; idx++) {
      await sb
        .from('task')
        .update({ taskOrder: idx + 1, updated_at: new Date().toISOString() })
        .eq('taskID', orderedIds[idx]);
    }
    const { data: tasks } = await sb.from('task').select('*').order('taskOrder');
    return (tasks || []).map(mapTask);
  },

  async createSubmission(formData) {
    const sb = await getSupabase();

    let assignmentId, freeText, file;
    if (formData instanceof FormData) {
      assignmentId = formData.get('assignmentId');
      freeText = formData.get('freeText');
      file = formData.get('file');
    } else {
      assignmentId = formData.assignmentId;
      freeText = formData.freeText;
      file = formData.file;
    }

    const assignmentID = parseInt(assignmentId, 10);
    const { data: assignment } = await sb.from('taskAssign').select('*, task:taskID(taskOrder)').eq('assignmentID', assignmentID).single();
    if (!assignment) throw new Error('Assignment not found');

    const { data: subResult, error: subError } = await sb
      .from('submission')
      .insert([
        {
          assignmentID,
          details: freeText || '',
          status: 'Pending Review',
        },
      ])
      .select()
      .single();

    if (subError) throw new Error(subError.message);

    let fileObj = null;
    if (file && file.name) {
      // Convert file to base64 data url for browser storage
      const reader = new FileReader();
      const base64Data = await new Promise((res) => {
        reader.onload = () => res(reader.result);
        reader.onerror = () => res('');
        reader.readAsDataURL(file);
      });

      const { data: fData } = await sb.from('submissionFile').insert([
        {
          submissionID: subResult.submissionID,
          fileName: file.name,
          filePath: base64Data || file.name,
          fileType: file.type || '',
          fileSize: file.size || 0,
        },
      ]).select().single();
      fileObj = fData;
    }

    await sb.from('taskAssign').update({ status: 'Pending Review' }).eq('assignmentID', assignmentID);

    // Auto-check next pair unlock
    await this._checkAndUnlockNextPair(assignment.internID);

    // Notify managers
    const { data: intern } = await sb.from('intern').select('userID').eq('internID', assignment.internID).single();
    if (intern) {
      const { data: user } = await sb.from('user').select('name').eq('userID', intern.userID).single();
      const { data: managers } = await sb.from('user').select('userID').eq('role', 'manager');
      if (managers) {
        for (const m of managers) {
          await sb.from('notification').insert([
            {
              userID: m.userID,
              message: `📥 ${user?.name || 'An intern'} has submitted Task ${assignment.task?.taskOrder} for review.`,
              type: 'info',
              link: '/manager/review-queue.html',
              read: 0,
            },
          ]);
        }
      }
    }

    const row = {
      ...subResult,
      internID: assignment.internID,
      taskID: assignment.taskID,
      taskOrder: assignment.task?.taskOrder,
    };
    return mapSubmission(row, fileObj);
  },

  async createReview(data) {
    const sb = await getSupabase();
    const session = JSON.parse(sessionStorage.getItem('itpas_session') || '{}');
    const submissionID = parseInt(data.submissionId, 10);
    const internID = parseInt(data.internId, 10);
    const action = STATUS_TO_ACTION[data.status] || data.status;

    await sb.from('review').insert([
      {
        submissionID,
        reviewerID: parseInt(session.userId, 10),
        feedback: data.comments || '',
        action,
      },
    ]);

    await sb.from('submission').update({ status: data.status }).eq('submissionID', submissionID);

    const { data: sub } = await sb.from('submission').select('assignmentID').eq('submissionID', submissionID).single();
    if (sub) {
      await sb.from('taskAssign').update({ status: data.status }).eq('assignmentID', sub.assignmentID);
    }

    const { data: intern } = await sb.from('intern').select('userID').eq('internID', internID).single();
    const { data: assignment } = await sb.from('taskAssign').select('*, task:taskID(taskOrder)').eq('assignmentID', sub?.assignmentID).single();

    if (intern) {
      if (data.status === 'Completed') {
        await sb.from('notification').insert([
          {
            userID: intern.userID,
            message: `🏆 Task ${assignment?.task?.taskOrder} has been marked as Completed. Great work!`,
            type: 'success',
            link: '/intern/tasks.html',
            read: 0,
          },
        ]);
        await this._checkAndUnlockNextPair(internID);
      } else if (data.status === 'Request Revision') {
        await sb.from('notification').insert([
          {
            userID: intern.userID,
            message: `⚠️ Task ${assignment?.task?.taskOrder} requires revision. Manager feedback: "${data.comments || 'Please review and resubmit.'}"`,
            type: 'warning',
            link: '/intern/tasks.html',
            read: 0,
          },
        ]);
      }
    }

    const { data: review } = await sb.from('review').select('*').eq('submissionID', submissionID).order('created_at', { ascending: false }).limit(1).single();
    return mapReview(review);
  },

  async createDailyReport(data) {
    const sb = await getSupabase();
    const { data: result, error } = await sb
      .from('dailyReport')
      .insert([
        {
          internID: parseInt(data.internId, 10),
          reportDate: data.date,
          taskAssigned: data.tasksAssigned || '',
          Activities: data.activities || '',
          Responsibilities: data.responsibilities || '',
          Gained: data.gained || '',
          Target: data.improvement || '',
          Problem: data.problemsFaced || '',
          Question: data.additionalQuestions || '',
        },
      ])
      .select()
      .single();

    if (error) throw new Error(error.message);

    const { data: intern } = await sb.from('intern').select('userID').eq('internID', parseInt(data.internId, 10)).single();
    if (intern) {
      const { data: user } = await sb.from('user').select('name').eq('userID', intern.userID).single();
      const { data: managers } = await sb.from('user').select('userID').eq('role', 'manager');
      if (managers) {
        for (const m of managers) {
          await sb.from('notification').insert([
            {
              userID: m.userID,
              message: `📋 ${user?.name || 'An intern'} has submitted a daily report.`,
              type: 'info',
              link: '/manager/reports.html',
              read: 0,
            },
          ]);
        }
      }
    }

    return mapDailyReport(result);
  },

  async markNotificationRead(id) {
    const sb = await getSupabase();
    const session = JSON.parse(sessionStorage.getItem('itpas_session') || '{}');
    await sb.from('notification').update({ read: 1 }).eq('notificationID', id).eq('userID', session.userId);
    return { success: true };
  },

  async markAllNotificationsRead() {
    const sb = await getSupabase();
    const session = JSON.parse(sessionStorage.getItem('itpas_session') || '{}');
    await sb.from('notification').update({ read: 1 }).eq('userID', session.userId);
    return { success: true };
  },

  // Automation helper
  async _checkAndUnlockNextPair(internID) {
    const sb = await getSupabase();
    const { data: assignments } = await sb.from('taskAssign').select('*, task:taskID(taskOrder)').eq('internID', internID);
    if (!assignments) return;

    const normalized = assignments.map((a) => ({ ...a, taskOrder: a.task?.taskOrder }));
    const { data: tasks } = await sb.from('task').select('taskOrder').order('taskOrder');
    if (!tasks) return;

    const pairs = [];
    for (let i = 0; i < tasks.length; i += 2) {
      pairs.push([tasks[i].taskOrder, tasks[i + 1] ? tasks[i + 1].taskOrder : null]);
    }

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
      const alreadyUnlocked = normalized.find((a) => a.taskOrder === numC) || (numD && normalized.find((a) => a.taskOrder === numD));
      if (alreadyUnlocked) continue;

      // Unlock pair C & D
      const { data: taskC } = await sb.from('task').select('*').eq('taskOrder', numC).single();
      let taskD = null;
      if (numD) {
        const resD = await sb.from('task').select('*').eq('taskOrder', numD).single();
        taskD = resD.data;
      }

      const assignedAt = new Date().toISOString();
      if (taskC) {
        await sb.from('taskAssign').insert([{ internID, taskID: taskC.taskID, assignedAt, dueDate: addDays(assignedAt, taskC.due || 7), status: 'In Progress' }]);
      }
      if (taskD) {
        await sb.from('taskAssign').insert([{ internID, taskID: taskD.taskID, assignedAt, dueDate: addDays(assignedAt, taskD.due || 7), status: 'In Progress' }]);
      }

      const { data: intern } = await sb.from('intern').select('userID').eq('internID', internID).single();
      if (intern) {
        const pairLabel = numD ? `Task ${numC} and Task ${numD}` : `Task ${numC}`;
        await sb.from('notification').insert([{
          userID: intern.userID,
          message: `🎉 ${pairLabel} ${numD ? 'have' : 'has'} been unlocked! Keep up the great work.`,
          type: 'success',
          link: '/intern/tasks.html',
          read: 0,
        }]);
      }
    }
  },
};

window.API = API;
