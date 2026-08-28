require('dotenv').config();
const express = require('express');
const bcrypt = require('bcryptjs');
const path = require('path');
const fs = require('fs');
const multer = require('multer');
const jwt = require('jsonwebtoken');
const supabase = require('./config/supabase');
const { signToken, authMiddleware, requireManager, JWT_SECRET } = require('./middleware/auth');
const {
  mapUser,
  mapIntern,
  mapTask,
  mapAssignment,
  mapSubmission,
  mapReview,
  mapDailyReport,
  mapNotification,
  STATUS_TO_ACTION,
} = require('./utils/mappers');
const {
  assignInitialTasks,
  checkAndUnlockNextPair,
  createNotification,
  createAssignment,
} = require('./services/automation');

const app = express();
const PORT = process.env.PORT || 3000;
const UPLOAD_DIR = process.env.UPLOAD_DIR || path.join(__dirname, 'uploads');

if (!fs.existsSync(UPLOAD_DIR)) {
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
}

const storage = multer.diskStorage({
  destination: UPLOAD_DIR,
  filename: (req, file, cb) => {
    const unique = Date.now() + '-' + Math.round(Math.random() * 1e9);
    cb(null, unique + '-' + file.originalname.replace(/[^a-zA-Z0-9._-]/g, '_'));
  },
});
const upload = multer({
  storage,
  limits: { fileSize: 10 * 1024 * 1024 },
});

app.use(express.json({ limit: '15mb' }));
app.use(express.urlencoded({ extended: true }));

// CORS for dev
app.use((req, res, next) => {
  res.header('Access-Control-Allow-Origin', '*');
  res.header('Access-Control-Allow-Headers', 'Authorization, Content-Type');
  res.header('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  if (req.method === 'OPTIONS') return res.sendStatus(200);
  next();
});

// ─── Auth ───────────────────────────────────────────────────────────────────

app.post('/api/auth/login', async (req, res) => {
  try {
    const { identifier, password } = req.body;
    if (!identifier || !password) {
      return res.status(400).json({ error: 'Email and password required' });
    }

    const { data: user, error } = await supabase
      .from('user')
      .select('*')
      .ilike('email', identifier.trim())
      .single();

    if (error || !user || !bcrypt.compareSync(password, user.password)) {
      return res.status(401).json({ success: false, message: 'Account not found or invalid credentials.' });
    }

    if (user.status === 'inactive') {
      return res.status(403).json({ success: false, message: 'Your account is inactive. Please contact the system administrator.' });
    }

    const token = signToken(user);
    return res.json({
      success: true,
      token,
      session: {
        userId: String(user.userID),
        role: user.role,
        name: user.name,
        email: user.email,
        loggedInAt: new Date().toISOString(),
      },
    });
  } catch (err) {
    console.error('Login error:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

app.get('/api/auth/me', authMiddleware, async (req, res) => {
  try {
    const { data: user, error } = await supabase
      .from('user')
      .select('*')
      .eq('userID', req.user.userId)
      .single();

    if (error || !user) return res.status(404).json({ error: 'User not found' });
    res.json(mapUser(user));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── Bootstrap (load all data for frontend cache) ───────────────────────────

app.get('/api/bootstrap', authMiddleware, async (req, res) => {
  try {
    const userId = req.user.userId;
    const role = req.user.role;

    let users = [];
    let interns = [];
    let assignments = [];
    let submissions = [];
    let dailyReports = [];

    if (role === 'manager') {
      const { data: allUsers } = await supabase.from('user').select('*');
      users = (allUsers || []).map(mapUser);

      const { data: allInterns } = await supabase.from('intern').select('*');
      interns = (allInterns || []).map(mapIntern);

      const { data: allAssign } = await supabase
        .from('taskAssign')
        .select('*, task:taskID(taskOrder)');
      assignments = (allAssign || []).map((a) =>
        mapAssignment({ ...a, taskOrder: a.task?.taskOrder })
      );

      submissions = await loadAllSubmissions();

      const { data: allReports } = await supabase
        .from('dailyReport')
        .select('*')
        .order('created_at', { ascending: false });
      dailyReports = (allReports || []).map(mapDailyReport);
    } else {
      const { data: singleUser } = await supabase
        .from('user')
        .select('*')
        .eq('userID', userId)
        .single();
      users = singleUser ? [mapUser(singleUser)] : [];

      const { data: intern } = await supabase
        .from('intern')
        .select('*')
        .eq('userID', userId)
        .single();
      interns = intern ? [mapIntern(intern)] : [];
      const internID = intern?.internID;

      if (internID) {
        const { data: internAssign } = await supabase
          .from('taskAssign')
          .select('*, task:taskID(taskOrder)')
          .eq('internID', internID);
        assignments = (internAssign || []).map((a) =>
          mapAssignment({ ...a, taskOrder: a.task?.taskOrder })
        );

        submissions = await loadSubmissionsForIntern(internID);

        const { data: internReports } = await supabase
          .from('dailyReport')
          .select('*')
          .eq('internID', internID)
          .order('created_at', { ascending: false });
        dailyReports = (internReports || []).map(mapDailyReport);
      }
    }

    const { data: allTasks } = await supabase
      .from('task')
      .select('*')
      .order('taskOrder');
    const tasks = (allTasks || []).map(mapTask);

    const reviews = await loadAllReviews();

    const { data: allNotifications } = await supabase
      .from('notification')
      .select('*')
      .eq('userID', userId)
      .order('created_at', { ascending: false });
    const notifications = (allNotifications || []).map(mapNotification);

    res.json({
      users,
      interns,
      tasks,
      assignments,
      submissions,
      feedback: reviews,
      dailyReports,
      notifications,
    });
  } catch (err) {
    console.error('Bootstrap error:', err);
    res.status(500).json({ error: err.message });
  }
});

async function loadAllSubmissions() {
  const { data: subs, error } = await supabase
    .from('submission')
    .select(`
      *,
      taskAssign!inner(internID, taskID, task:taskID(taskOrder)),
      submissionFile(*)
    `)
    .order('created_at', { ascending: false });

  if (error || !subs) return [];

  return subs.map((s) => {
    const file = s.submissionFile && s.submissionFile.length ? s.submissionFile[0] : null;
    const row = {
      ...s,
      internID: s.taskAssign?.internID,
      taskID: s.taskAssign?.taskID,
      taskOrder: s.taskAssign?.task?.taskOrder,
    };
    return mapSubmission(row, file);
  });
}

async function loadSubmissionsForIntern(internID) {
  const { data: subs, error } = await supabase
    .from('submission')
    .select(`
      *,
      taskAssign!inner(internID, taskID, task:taskID(taskOrder)),
      submissionFile(*)
    `)
    .eq('taskAssign.internID', internID)
    .order('created_at', { ascending: false });

  if (error || !subs) return [];

  return subs.map((s) => {
    const file = s.submissionFile && s.submissionFile.length ? s.submissionFile[0] : null;
    const row = {
      ...s,
      internID: s.taskAssign?.internID,
      taskID: s.taskAssign?.taskID,
      taskOrder: s.taskAssign?.task?.taskOrder,
    };
    return mapSubmission(row, file);
  });
}

async function loadAllReviews() {
  const { data: reviews } = await supabase
    .from('review')
    .select('*')
    .order('created_at', { ascending: false });
  return (reviews || []).map(mapReview);
}

// ─── Users ──────────────────────────────────────────────────────────────────

app.put('/api/users/:id', authMiddleware, async (req, res) => {
  try {
    const userID = parseInt(req.params.id, 10);
    if (Number(req.user.userId) !== userID && req.user.role !== 'manager') {
      return res.status(403).json({ error: 'Forbidden' });
    }

    const { name, email, phone, photo, password } = req.body;
    const { data: existing } = await supabase
      .from('user')
      .select('*')
      .eq('userID', userID)
      .single();

    if (!existing) return res.status(404).json({ error: 'User not found' });

    let hashedPassword = existing.password;
    if (password) hashedPassword = bcrypt.hashSync(password, 10);

    const { data: updated, error } = await supabase
      .from('user')
      .update({
        name: name ?? existing.name,
        email: email ?? existing.email,
        phoneNum: phone ?? existing.phoneNum,
        image: photo ?? existing.image,
        password: hashedPassword,
        updated_at: new Date().toISOString(),
      })
      .eq('userID', userID)
      .select()
      .single();

    if (error) return res.status(400).json({ error: error.message });
    res.json(mapUser(updated));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── Interns ────────────────────────────────────────────────────────────────

app.post('/api/interns', authMiddleware, requireManager, async (req, res) => {
  try {
    const { name, email, password, phone, photo, university, course, startDate, endDate } = req.body;

    const { data: existing } = await supabase
      .from('user')
      .select('userID')
      .ilike('email', email.trim())
      .single();

    if (existing) return res.status(400).json({ error: 'Email already exists' });

    const hash = bcrypt.hashSync(password, 10);

    const { data: userResult, error: userError } = await supabase
      .from('user')
      .insert([
        {
          email: email.trim(),
          name,
          password: hash,
          role: 'intern',
          phoneNum: phone || '',
          image: photo || '',
          status: 'active',
        },
      ])
      .select()
      .single();

    if (userError || !userResult) {
      return res.status(400).json({ error: userError?.message || 'Could not create user' });
    }

    const { data: internResult, error: internError } = await supabase
      .from('intern')
      .insert([
        {
          userID: userResult.userID,
          university,
          course,
          startDate,
          endDate,
        },
      ])
      .select()
      .single();

    if (internError || !internResult) {
      return res.status(400).json({ error: internError?.message || 'Could not create intern' });
    }

    await assignInitialTasks(internResult.internID);

    await createNotification(
      userResult.userID,
      'Welcome to InternSpect! Task 1 and Task 2 have been assigned to you.',
      'success',
      '/intern/tasks.html'
    );

    const { data: managers } = await supabase
      .from('user')
      .select('userID')
      .eq('role', 'manager');

    if (managers) {
      for (const m of managers) {
        await createNotification(
          m.userID,
          `👤 New intern ${name} has been registered. Task 1 & 2 have been auto-assigned.`,
          'success',
          '/manager/interns.html'
        );
      }
    }

    res.json({
      user: mapUser(userResult),
      intern: mapIntern(internResult),
    });
  } catch (err) {
    console.error('Create intern error:', err);
    res.status(500).json({ error: err.message });
  }
});

app.put('/api/interns/:id', authMiddleware, async (req, res) => {
  try {
    const internID = parseInt(req.params.id, 10);
    const { university, course, startDate, endDate } = req.body;

    const { data: updated, error } = await supabase
      .from('intern')
      .update({ university, course, startDate, endDate })
      .eq('internID', internID)
      .select()
      .single();

    if (error) return res.status(400).json({ error: error.message });
    res.json(mapIntern(updated));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/interns/:id', authMiddleware, requireManager, async (req, res) => {
  try {
    const internID = parseInt(req.params.id, 10);
    const { data: intern } = await supabase
      .from('intern')
      .select('userID')
      .eq('internID', internID)
      .single();

    if (!intern) return res.status(404).json({ error: 'Intern not found' });

    // Cascade delete via deleting user
    const { error } = await supabase.from('user').delete().eq('userID', intern.userID);
    if (error) return res.status(400).json({ error: error.message });

    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/interns/:id/reset-password', authMiddleware, requireManager, async (req, res) => {
  try {
    const internID = parseInt(req.params.id, 10);
    const { data: intern } = await supabase
      .from('intern')
      .select('userID')
      .eq('internID', internID)
      .single();

    if (!intern) return res.status(404).json({ error: 'Intern not found' });

    const { newPassword } = req.body;
    if (!newPassword) return res.status(400).json({ error: 'New password required' });

    const hash = bcrypt.hashSync(newPassword, 10);
    await supabase.from('user').update({ password: hash }).eq('userID', intern.userID);

    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.put('/api/interns/:id/status', authMiddleware, requireManager, async (req, res) => {
  try {
    const internID = parseInt(req.params.id, 10);
    const { data: intern } = await supabase
      .from('intern')
      .select('userID')
      .eq('internID', internID)
      .single();

    if (!intern) return res.status(404).json({ error: 'Intern not found' });

    const { status } = req.body;
    await supabase.from('user').update({ status }).eq('userID', intern.userID);
    res.json({ success: true, status });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/interns/:id/unlock-task', authMiddleware, requireManager, async (req, res) => {
  try {
    const internID = parseInt(req.params.id, 10);
    const { taskId } = req.body;

    const { data: task } = await supabase
      .from('task')
      .select('*')
      .eq('taskID', taskId)
      .single();

    if (!task) return res.status(404).json({ error: 'Task not found' });

    const { data: existing } = await supabase
      .from('taskAssign')
      .select('*')
      .eq('internID', internID)
      .eq('taskID', taskId)
      .single();

    if (existing) return res.status(400).json({ error: 'Task already assigned' });

    await createAssignment(internID, task.taskID, task.taskOrder);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── Tasks ──────────────────────────────────────────────────────────────────

app.post('/api/tasks', authMiddleware, requireManager, async (req, res) => {
  try {
    const { taskNumber, title, description, due } = req.body;
    const { data, error } = await supabase
      .from('task')
      .insert([
        {
          taskOrder: taskNumber,
          title,
          description: description || '',
          due: due || 7,
        },
      ])
      .select()
      .single();

    if (error) return res.status(400).json({ error: error.message });
    res.json(mapTask(data));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.put('/api/tasks/:id', authMiddleware, requireManager, async (req, res) => {
  try {
    const taskID = parseInt(req.params.id, 10);
    const { taskNumber, title, description, due } = req.body;

    const { data, error } = await supabase
      .from('task')
      .update({
        taskOrder: taskNumber,
        title,
        description,
        due: due || 7,
        updated_at: new Date().toISOString(),
      })
      .eq('taskID', taskID)
      .select()
      .single();

    if (error) return res.status(400).json({ error: error.message });
    res.json(mapTask(data));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/tasks/:id', authMiddleware, requireManager, async (req, res) => {
  try {
    const taskID = parseInt(req.params.id, 10);
    const { error } = await supabase.from('task').delete().eq('taskID', taskID);
    if (error) return res.status(400).json({ error: error.message });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/tasks/reorder', authMiddleware, requireManager, async (req, res) => {
  try {
    const { orderedIds } = req.body;
    if (!Array.isArray(orderedIds)) return res.status(400).json({ error: 'orderedIds required' });

    for (let idx = 0; idx < orderedIds.length; idx++) {
      const id = parseInt(orderedIds[idx], 10);
      await supabase
        .from('task')
        .update({ taskOrder: idx + 1, updated_at: new Date().toISOString() })
        .eq('taskID', id);
    }

    const { data: tasks } = await supabase
      .from('task')
      .select('*')
      .order('taskOrder');

    res.json((tasks || []).map(mapTask));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── Submissions ────────────────────────────────────────────────────────────

app.post('/api/submissions', authMiddleware, upload.single('file'), async (req, res) => {
  try {
    const { assignmentId, freeText, internId } = req.body;
    const assignmentID = parseInt(assignmentId, 10);

    const { data: assignment } = await supabase
      .from('taskAssign')
      .select('*, task:taskID(taskOrder)')
      .eq('assignmentID', assignmentID)
      .single();

    if (!assignment) return res.status(404).json({ error: 'Assignment not found' });

    const { data: subResult, error: subError } = await supabase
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

    if (subError || !subResult) {
      return res.status(400).json({ error: subError?.message || 'Failed to submit' });
    }

    const submissionID = subResult.submissionID;
    let fileObj = null;

    if (req.file) {
      const { data: fileData } = await supabase
        .from('submissionFile')
        .insert([
          {
            submissionID,
            fileName: req.file.originalname,
            filePath: req.file.filename,
            fileType: req.file.mimetype,
            fileSize: req.file.size,
          },
        ])
        .select()
        .single();
      fileObj = fileData;
    }

    await supabase
      .from('taskAssign')
      .update({ status: 'Pending Review' })
      .eq('assignmentID', assignmentID);

    await checkAndUnlockNextPair(assignment.internID);

    const { data: intern } = await supabase
      .from('intern')
      .select('userID')
      .eq('internID', assignment.internID)
      .single();

    if (intern) {
      const { data: user } = await supabase
        .from('user')
        .select('name')
        .eq('userID', intern.userID)
        .single();

      const { data: managers } = await supabase
        .from('user')
        .select('userID')
        .eq('role', 'manager');

      if (managers) {
        for (const m of managers) {
          await createNotification(
            m.userID,
            `📥 ${user?.name || 'An intern'} has submitted Task ${assignment.task?.taskOrder} for review.`,
            'info',
            '/manager/review-queue.html'
          );
        }
      }
    }

    const row = {
      ...subResult,
      internID: assignment.internID,
      taskID: assignment.taskID,
      taskOrder: assignment.task?.taskOrder,
    };

    res.json(mapSubmission(row, fileObj));
  } catch (err) {
    console.error('Submission error:', err);
    res.status(500).json({ error: err.message });
  }
});

// ─── Reviews ────────────────────────────────────────────────────────────────

app.post('/api/reviews', authMiddleware, requireManager, async (req, res) => {
  try {
    const { submissionId, internId, status, comments } = req.body;
    const submissionID = parseInt(submissionId, 10);
    const internID = parseInt(internId, 10);
    const action = STATUS_TO_ACTION[status] || status;

    await supabase.from('review').insert([
      {
        submissionID,
        reviewerID: req.user.userId,
        feedback: comments || '',
        action,
      },
    ]);

    await supabase
      .from('submission')
      .update({ status })
      .eq('submissionID', submissionID);

    const { data: sub } = await supabase
      .from('submission')
      .select('assignmentID')
      .eq('submissionID', submissionID)
      .single();

    if (sub) {
      await supabase
        .from('taskAssign')
        .update({ status })
        .eq('assignmentID', sub.assignmentID);
    }

    const { data: intern } = await supabase
      .from('intern')
      .select('userID')
      .eq('internID', internID)
      .single();

    const { data: assignment } = await supabase
      .from('taskAssign')
      .select('*, task:taskID(taskOrder)')
      .eq('assignmentID', sub?.assignmentID)
      .single();

    if (intern) {
      if (status === 'Completed') {
        await createNotification(
          intern.userID,
          `🏆 Task ${assignment?.task?.taskOrder} has been marked as Completed. Great work!`,
          'success',
          '/intern/tasks.html'
        );
        await checkAndUnlockNextPair(internID);
      } else if (status === 'Request Revision') {
        await createNotification(
          intern.userID,
          `⚠️ Task ${assignment?.task?.taskOrder} requires revision. Manager feedback: "${comments || 'Please review and resubmit.'}"`,
          'warning',
          '/intern/tasks.html'
        );
      }
    }

    const { data: review } = await supabase
      .from('review')
      .select('*')
      .eq('submissionID', submissionID)
      .order('created_at', { ascending: false })
      .limit(1)
      .single();

    res.json(mapReview(review));
  } catch (err) {
    console.error('Review error:', err);
    res.status(500).json({ error: err.message });
  }
});

// ─── Daily Reports ────────────────────────────────────────────────────────

app.post('/api/daily-reports', authMiddleware, async (req, res) => {
  try {
    const {
      internId, date, tasksAssigned, activities, responsibilities,
      gained, improvement, problemsFaced, additionalQuestions,
    } = req.body;

    const { data: result, error } = await supabase
      .from('dailyReport')
      .insert([
        {
          internID: parseInt(internId, 10),
          reportDate: date,
          taskAssigned: tasksAssigned || '',
          Activities: activities || '',
          Responsibilities: responsibilities || '',
          Gained: gained || '',
          Target: improvement || '',
          Problem: problemsFaced || '',
          Question: additionalQuestions || '',
        },
      ])
      .select()
      .single();

    if (error) return res.status(400).json({ error: error.message });

    const { data: intern } = await supabase
      .from('intern')
      .select('userID')
      .eq('internID', parseInt(internId, 10))
      .single();

    if (intern) {
      const { data: user } = await supabase
        .from('user')
        .select('name')
        .eq('userID', intern.userID)
        .single();

      const { data: managers } = await supabase
        .from('user')
        .select('userID')
        .eq('role', 'manager');

      if (managers) {
        for (const m of managers) {
          await createNotification(
            m.userID,
            `📋 ${user?.name || 'An intern'} has submitted a daily report.`,
            'info',
            '/manager/reports.html'
          );
        }
      }
    }

    res.json(mapDailyReport(result));
  } catch (err) {
    console.error('Daily report error:', err);
    res.status(500).json({ error: err.message });
  }
});

// ─── Notifications ────────────────────────────────────────────────────────

app.put('/api/notifications/:id/read', authMiddleware, async (req, res) => {
  try {
    await supabase
      .from('notification')
      .update({ read: 1 })
      .eq('notificationID', parseInt(req.params.id, 10))
      .eq('userID', req.user.userId);

    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.put('/api/notifications/read-all', authMiddleware, async (req, res) => {
  try {
    await supabase
      .from('notification')
      .update({ read: 1 })
      .eq('userID', req.user.userId);

    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── Files ──────────────────────────────────────────────────────────────────

app.get('/api/files/:id', async (req, res) => {
  try {
    let userId = null;
    const header = req.headers.authorization;
    if (header && header.startsWith('Bearer ')) {
      try {
        userId = jwt.verify(header.slice(7), JWT_SECRET).userId;
      } catch { /* fall through */ }
    }
    if (!userId && req.query.token) {
      try {
        userId = jwt.verify(req.query.token, JWT_SECRET).userId;
      } catch { /* fall through */ }
    }
    if (!userId) return res.status(401).json({ error: 'Authentication required' });

    const { data: file } = await supabase
      .from('submissionFile')
      .select('*')
      .eq('fileID', parseInt(req.params.id, 10))
      .single();

    if (!file) return res.status(404).json({ error: 'File not found' });
    const filePath = path.join(UPLOAD_DIR, file.filePath);
    if (!fs.existsSync(filePath)) return res.status(404).json({ error: 'File not found on disk' });
    res.download(filePath, file.fileName);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── Static frontend ────────────────────────────────────────────────────────

const staticRoot = path.join(__dirname, '..');
app.use(express.static(staticRoot));

app.listen(PORT, () => {
  console.log(`[ITPAS] Server running at http://localhost:${PORT}`);
  console.log(`[ITPAS] Cloud Database (Supabase): ${process.env.SUPABASE_URL}`);
  console.log('[ITPAS] Press Ctrl+C to stop the server.');
});
