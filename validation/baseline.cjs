const { validateSlot } = require('../src/lib/routine-generator/conflictValidator.ts');

function domains(input, activity) {
  const isLab = activity.courseType !== 'Theory';
  const rooms = input.rooms.filter(room => room.is_active && (room.room_type === 'lab') === isLab);
  const starts = isLab ? [1, 4, 7] : [1, 2, 3, 4, 5, 6, 7, 8, 9];
  const values = [];
  for (const dayOfWeek of [0, 1, 2, 3, 4]) {
    for (const startPeriod of starts) {
      const endPeriod = startPeriod + activity.duration - 1;
      if (endPeriod > 9) continue;
      for (const room of rooms) {
        const value = { activityId: activity.id, dayOfWeek, startPeriod, endPeriod,
          roomNumber: room.room_number };
        if (validateSlot(value, [], input).isValid) values.push(value);
      }
    }
  }
  return values;
}

function chronologicalBaseline(input) {
  const activities = [...input.activities];
  const values = new Map(activities.map(activity => [activity.id, domains(input, activity)]));
  const assignments = [];
  let nodes = 0;
  let backtracks = 0;
  function search(index) {
    if (nodes >= input.options.maxNodes) return false;
    nodes++;
    if (index === activities.length) return true;
    const activity = activities[index];
    for (const value of values.get(activity.id)) {
      if (!validateSlot(value, assignments, input).isValid) continue;
      assignments.push(value);
      if (search(index + 1)) return true;
      assignments.pop();
      backtracks++;
      if (nodes >= input.options.maxNodes) return false;
    }
    return false;
  }
  const found = search(0);
  return { found, nodes, backtracks, assignments: found ? assignments : [] };
}

module.exports = { chronologicalBaseline };
